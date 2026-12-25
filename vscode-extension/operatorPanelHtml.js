'use strict';

// The static HTML shell and sandboxed client script for the YCDA Operator
// Console webview. Kept in its own module so the provider and the markup stay
// within the 400-line per-file budget. The script only talks through the
// strict uiBridge protocol and never has Node access.

const { panelScript } = require('./operatorPanelScript');

function panelHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>YCDA Operator</title>
<style>
  :root {
    color-scheme: light dark;
  }
  body {
    margin: 0;
    padding: 12px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }
  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  h1 {
    font-size: 14px;
    margin: 0;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--vscode-sideBarTitle-foreground);
  }
  button {
    font-family: inherit;
    cursor: pointer;
  }
  .notice, .empty {
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
    margin: 8px 0;
  }
  .error {
    display: block;
    margin: 8px 0;
    padding: 8px;
    border: 1px solid var(--vscode-inputValidation-errorBorder, #be1100);
    background: var(--vscode-inputValidation-errorBackground, rgba(190, 17, 0, 0.15));
    color: var(--vscode-inputValidation-errorForeground, #f48771);
    border-radius: 4px;
    font-size: 12px;
  }
  .preset {
    display: block;
    width: 100%;
    text-align: left;
    padding: 8px;
    margin: 0 0 6px;
    border: 1px solid var(--vscode-panel-border, transparent);
    border-radius: 4px;
    background: var(--vscode-editor-background);
    color: inherit;
  }
  .preset:hover { border-color: var(--vscode-focusBorder); }
  .preset.selected { border-color: var(--vscode-focusBorder); background: var(--vscode-list-hoverBackground, rgba(0, 0, 0, 0.1)); }
  .preset strong { display: block; }
  .preset span { display: block; font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  #goal {
    width: 100%;
    box-sizing: border-box;
    margin: 6px 0;
    padding: 8px;
    font-family: inherit;
    font-size: 12px;
    color: var(--vscode-input-foreground);
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 4px;
    resize: vertical;
  }
  #start-btn {
    width: 100%;
    padding: 6px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 4px;
  }
  #start-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .job-row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 4px 8px;
    width: 100%;
    text-align: left;
    padding: 8px;
    margin: 0 0 6px;
    border: 1px solid var(--vscode-panel-border, transparent);
    border-radius: 4px;
    background: var(--vscode-editor-background);
    color: inherit;
  }
  .job-row:hover {
    border-color: var(--vscode-focusBorder);
  }
  .goal {
    grid-column: 1 / -1;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pill {
    padding: 2px 8px;
    border-radius: 10px;
    font-size: 11px;
    white-space: nowrap;
  }
  .pill.done { background: var(--vscode-testing-iconPassed, rgba(0, 128, 0, 0.2)); color: var(--vscode-testing-iconPassed, #89d185); }
  .pill.running { background: var(--vscode-testing-iconQueued, rgba(0, 122, 204, 0.2)); color: var(--vscode-testing-iconQueued, #75beff); }
  .pill.blocked { background: var(--vscode-testing-iconFailed, rgba(190, 17, 0, 0.2)); color: var(--vscode-testing-iconFailed, #f48771); }
  .pill.waiting { background: var(--vscode-charts-yellow, rgba(219, 160, 36, 0.2)); color: var(--vscode-charts-yellow, #e2c08d); }
  .waiting-line { color: var(--vscode-charts-yellow, #e2c08d); }
  .phase { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .timeline {
    list-style: none;
    display: flex;
    padding: 0;
    margin: 10px 0;
    gap: 4px;
  }
  .timeline li {
    flex: 1;
    font-size: 11px;
    text-align: center;
    color: var(--vscode-descriptionForeground);
  }
  .timeline .dot {
    display: block;
    height: 8px;
    border-radius: 4px;
    background: var(--vscode-panel-border, #555);
    margin-bottom: 4px;
  }
  .timeline li.done .dot { background: var(--vscode-testing-iconPassed, #89d185); }
  .timeline li.current .dot { background: var(--vscode-testing-iconQueued, #75beff); }
  .meta { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
  .role { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .status-line { color: var(--vscode-descriptionForeground); font-size: 12px; }
  #blocked {
    margin: 10px 0;
    padding: 10px;
    border-radius: 4px;
    background: var(--vscode-inputValidation-errorBackground, rgba(190, 17, 0, 0.15));
    border: 1px solid var(--vscode-inputValidation-errorBorder, #be1100);
  }
  #blocked strong { color: var(--vscode-inputValidation-errorForeground, #f48771); }
  #blocked p { margin: 6px 0 0; font-size: 12px; }
  .blocked-when { margin: 4px 0 0; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .blocked-btn {
    margin-top: 8px;
    padding: 4px 8px;
    background: var(--vscode-button-secondaryBackground, var(--vscode-button-background));
    color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground));
    border: none;
    border-radius: 4px;
  }
  .last-checkpoint { margin: 4px 0 0; font-size: 12px; color: var(--vscode-descriptionForeground); }
  #toast {
    display: block;
    margin: 8px 0;
    padding: 6px 8px;
    border-radius: 4px;
    background: var(--vscode-notifications-background, var(--vscode-editor-background));
    border: 1px solid var(--vscode-notifications-border, transparent);
    font-size: 12px;
  }
  .onboarding {
    margin: 0 0 10px;
    padding: 10px;
    border-radius: 4px;
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-focusBorder);
  }
  .onboarding h2 { margin: 0 0 6px; font-size: 13px; }
  .onboarding ul { margin: 0 0 8px; padding-left: 18px; }
  .onboarding li { font-size: 12px; margin: 2px 0; }
  .onboarding button {
    padding: 4px 10px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 4px;
  }
</style>
</head>
<body>
<header>
  <h1>YCDA Operator</h1>
</header>
<div class="notice" id="notice" hidden></div>
<div class="error" id="error" hidden></div>
<div id="toast" hidden></div>
<div class="onboarding" id="onboarding" hidden>
  <h2>Welcome</h2>
  <ul id="onboarding-list"></ul>
  <button id="onboarding-dismiss">Got it</button>
</div>
<section id="start">
  <h2>Start a job</h2>
  <div id="presets"></div>
  <textarea id="goal" rows="3" placeholder="Describe what the job should do…"></textarea>
  <button id="start-btn" disabled>Start job</button>
  <div class="notice" id="start-status" hidden></div>
</section>
<section id="jobs"></section>
<section id="detail" hidden>
  <h2 id="detail-goal"></h2>
  <div class="meta">
    <span class="pill" id="detail-pill"></span>
    <span class="role" id="detail-role"></span>
  </div>
  <ol class="timeline" id="detail-timeline"></ol>
  <p class="status-line" id="detail-status"></p>
  <p class="last-checkpoint" id="detail-checkpoint" hidden></p>
  <p class="waiting-line" id="detail-waiting" hidden></p>
  <div id="blocked" hidden>
    <strong>Waiting for a decision</strong>
    <p id="blocked-text"></p>
    <p class="blocked-when" id="blocked-when"></p>
    <button class="blocked-btn" id="blocked-copy">Copy details for a developer</button>
  </div>
</section>
<script>
${panelScript()}
</script>
</body>
</html>`;
}

module.exports = { panelHtml };
