/** AtomMixAR — Admin: system maintenance (record counts, cleanup, backup, results per school year / grade level). */
AppAuth.requireRole("admin", function () {
  const $ = id => document.getElementById(id);

  const NODES = { students: "users", staff: "staff", quizzes: "quizzes", scores: "scores" };
  const data = { students: {}, staff: {}, quizzes: {}, scores: {} };
  let roster = {}; // students/{uid}/section (set by admin)

  function note(msg, ok) {
    const a = $("mAlert");
    a.textContent = msg;
    a.className = "alert " + (ok ? "alert-ok" : "alert-error") + " show";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ---------- School year / grade helpers ----------
  // PH school year: June to May. Dec 2026 = "2026-2027", Mar 2027 = "2026-2027"
  function schoolYearOf(ts) {
    if (!ts) return "No date";
    const d = new Date(ts);
    const start = d.getMonth() >= 5 ? d.getFullYear() : d.getFullYear() - 1;
    return start + "-" + (start + 1);
  }

  function sectionOf(r) {
    const s = roster[r.uid];
    const u = data.students[r.uid];
    return (s && s.section) || (u && u.section) || "";
  }

  // "GR.10 PIO" -> "10", "Grade 11 - STEM" -> "11", else "other"
  function gradeOf(r) {
    const m = String(sectionOf(r)).match(/(?:gr(?:ade)?\.?\s*)?(1[0-2])\b/i);
    return m ? m[1] : "other";
  }

  function allResults() {
    return ScoreUtil.list(data.scores, { users: data.students, quizzes: data.quizzes })
      .map(r => Object.assign(r, { sy: schoolYearOf(r.date), grade: gradeOf(r), section: sectionOf(r) }));
  }

  function selected() {
    const sy = $("syFilter").value;
    const g = $("gradeFilter").value;
    return allResults().filter(r => (!sy || r.sy === sy) && (!g || r.grade === g));
  }

  function renderBySchoolYear() {
    const all = allResults();
    const years = [...new Set(all.map(r => r.sy))].sort().reverse();

    $("syBody").innerHTML = years.map(sy => {
      const rows = all.filter(r => r.sy === sy);
      const c = g => rows.filter(r => r.grade === g).length;
      return `<tr><td><strong>${sy}</strong></td><td>${c("10")}</td><td>${c("11")}</td><td>${c("12")}</td><td>${c("other")}</td><td>${rows.length}</td></tr>`;
    }).join("");
    $("syEmpty").classList.toggle("hidden", years.length > 0);

    const cur = $("syFilter").value;
    $("syFilter").innerHTML = '<option value="">All school years</option>' +
      years.map(y => `<option value="${y}">SY ${y}</option>`).join("");
    $("syFilter").value = years.includes(cur) ? cur : "";
  }

  // ---------- Connection + counters ----------
  db.ref(".info/connected").on("value", s => {
    $("dbStatus").textContent = s.val() ? "Connected" : "Offline";
  });

  db.ref("students").on("value", s => {
    roster = s.val() || {};
    renderBySchoolYear();
  }, err => console.warn("Cannot read students:", err));

  Object.entries(NODES).forEach(([key, node]) => {
    db.ref(node).on("value", s => {
      data[key] = s.val() || {};
      $("cnt-" + key).textContent = key === "scores"
        ? ScoreUtil.list(data[key]).length
        : Object.keys(data[key]).length;
      renderBySchoolYear();
    }, err => console.error("Cannot read " + node + ":", err));
  });

  // ---------- Download helper ----------
  function download(obj, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function groupBySchoolYear(rows, mapper) {
    const grouped = {};
    rows.forEach(r => {
      grouped[r.sy] = grouped[r.sy] || {};
      const key = r.grade === "other" ? "other" : "grade" + r.grade;
      (grouped[r.sy][key] = grouped[r.sy][key] || []).push(mapper ? mapper(r) : r);
    });
    return grouped;
  }

  // ---------- Download selected (school year / grade level) ----------
  $("syBackupBtn").addEventListener("click", () => {
    const rows = selected();
    if (!rows.length) { note("No results match that school year / grade level."); return; }
    const grouped = groupBySchoolYear(rows, r => ({
      id: r.id, studentID: r.studentEmail || r.studentName || "", uid: r.uid,
      section: r.section, quiz: r.quizTitle, score: r.score, total: r.total, date: r.date
    }));
    download({ exportedAt: new Date().toISOString(), schoolYears: grouped },
      "atommixar-results-" + ($("syFilter").value || "all") + "-" +
      ($("gradeFilter").value ? "grade" + $("gradeFilter").value : "all-grades") + ".json");
  });

  // ---------- Remove selected ----------
  $("syClearBtn").addEventListener("click", () => {
    if (!$("syFilter").value && !$("gradeFilter").value) {
      note("Choose a school year and/or grade level first. To remove by age, use the cleanup below.");
      return;
    }
    const rows = selected();
    if (!rows.length) { note("No results match that selection."); return; }
    const g = $("gradeFilter").value;
    const label = ($("syFilter").value ? "SY " + $("syFilter").value : "all school years") + " / " +
                  (g ? (g === "other" ? "Other" : "Grade " + g) : "all grade levels");
    if (!confirm("Permanently remove " + rows.length + " result(s) for " + label + "? Download them first. This cannot be undone.")) return;
    const updates = {};
    rows.forEach(r => { updates[r.id] = null; });
    db.ref("scores").update(updates)
      .then(() => note(rows.length + " result(s) removed.", true))
      .catch(e => note(e.message));
  });

  // ---------- Clean up old results (by age) ----------
  $("clearBtn").addEventListener("click", () => {
    const days = Number($("ageSel").value);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      note("Enter a whole number of days from 1 to 3650.");
      return;
    }
    const cutoff = Date.now() - days * 86400000;
    const updates = {};
    ScoreUtil.list(data.scores).forEach(r => { if (r.date && r.date < cutoff) updates[r.id] = null; });
    const n = Object.keys(updates).length;
    if (!n) { note("No results are older than " + days + " day" + (days === 1 ? "" : "s") + "."); return; }
    if (!confirm("Permanently remove " + n + " quiz result" + (n === 1 ? "" : "s") + " older than " + days + " day" + (days === 1 ? "" : "s") + "?")) return;
    db.ref("scores").update(updates)
      .then(() => note(n + " old result" + (n === 1 ? "" : "s") + " removed.", true))
      .catch(e => note(e.message));
  });

  // ---------- Full backup (also grouped by school year + grade level) ----------
  $("backupBtn").addEventListener("click", () => {
    download({
      exportedAt: new Date().toISOString(),
      users: data.students,
      quizzes: data.quizzes,
      scores: data.scores,
      resultsBySchoolYear: groupBySchoolYear(allResults())
    }, "atommixar-backup-" + new Date().toISOString().slice(0, 10) + ".json");
  });
});