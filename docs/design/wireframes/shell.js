// Wraps a wireframe's <main id="page"> in the shared shell (S-01), so the shell is drawn once.
// <body data-nav="board" data-crumb="Board" data-level="project|org" data-note="…"> controls it.
(function () {
  const b = document.body;
  const nav = b.dataset.nav || "";
  const level = b.dataset.level || "project";
  const crumb = b.dataset.crumb || "";
  const note = b.dataset.note || "";
  const link = (key, href, label) =>
    `<a href="${href}" class="${nav === key ? "on" : ""}">${label}</a>`;
  const later = (label, rel) => `<a class="later" title="Room left for ${rel}">${label} · ${rel}</a>`;

  const projectNav = `
    <div class="label">Project</div>
    ${link("overview", "12-pm-overview.html", "Overview")}
    ${link("board", "08-board-list.html", "Board")}
    ${link("gantt", "13-gantt.html", "Gantt")}
    ${link("docs", "10-documents.html", "Documents")}
    ${link("activity", "11-activity.html", "Activity")}
    ${link("settings", "06-project-settings.html", "Settings")}
    <div class="label">Views</div>
    ${later("Developer", "R3")}
    ${later("Requirements", "R4")}
    ${later("Design · QA", "R4")}`;
  const orgNav = `
    <div class="label">Organization</div>
    ${link("projects", "05-projects.html", "Projects")}
    ${link("org", "04-org-admin.html", "Settings &amp; members")}
    ${later("Reports · Portfolio", "R4")}`;

  const page = document.getElementById("page");
  const shell = document.createElement("div");
  shell.className = "app";
  shell.innerHTML = `
    <aside class="side">
      <div class="switch"><span><b>Acme Studio</b></span><span class="muted">⌄</span></div>
      ${level === "project" ? `<div class="switch"><span>Client Portal Rebuild</span><span class="muted">⌄</span></div>` : ""}
      ${level === "project" ? projectNav : ""}
      ${orgNav}
      <div style="flex:1"></div>
      <a class="muted small" href="01-shell.html">⌘K Search · switch</a>
    </aside>
    <div class="main">
      <div class="top">
        <span class="crumbs">Acme Studio${level === "project" ? " / Client Portal Rebuild" : ""} / <b>${crumb}</b></span>
        <span class="right live">Live</span>
        <span class="avatar"></span>
      </div>
      <div class="content" id="content"></div>
    </div>`;
  page.replaceWith(shell);
  shell.querySelector("#content").append(...page.childNodes);
  if (note) {
    const n = document.createElement("div");
    n.className = "wf-note";
    n.innerHTML = note;
    document.body.prepend(n);
  }
})();
