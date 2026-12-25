'use strict';

// The sandboxed client script for the Operator Console webview. Kept separate
// from the HTML shell so both files stay within the per-file line budget. The
// script only talks through the strict uiBridge protocol and never has Node
// access.

function panelScript() {
  return `window.onerror = function (message, source, line) {
  var errorEl = document.getElementById('error');
  if (errorEl) {
    errorEl.hidden = false;
    errorEl.textContent = 'Console error: ' + message + ' (line ' + line + ')';
  }
};
const vscode = acquireVsCodeApi();
const PHASES = ['Plan', 'Test', 'Implement', 'Review', 'Verify'];
var selectedPreset = null;
var selectedJobId = null;
var toastTimer = null;

var presetsBox = document.getElementById('presets');
if (presetsBox) {
  presetsBox.innerHTML = '<p class="empty">Console ready — waiting for presets…</p>';
}

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pillClass(job) {
  if (job.awaiting) return 'waiting';
  if (job.status === 'complete') return 'done';
  if (job.status === 'blocked') return 'blocked';
  return 'running';
}

function renderJobs(jobs, notice) {
  var noticeEl = document.getElementById('notice');
  noticeEl.hidden = !notice;
  noticeEl.textContent = notice || '';
  var list = document.getElementById('jobs');
  if (!jobs.length) {
    list.innerHTML = '<p class="empty">No jobs yet.</p>';
    return;
  }
  list.innerHTML = jobs.map(function (job) {
    return '<button class="job-row" data-id="' + esc(job.id) + '">' +
      '<span class="goal">' + esc(job.goal || 'Untitled job') + '</span>' +
      '<span class="pill ' + pillClass(job) + '">' + esc(job.friendlyStatus) + '</span>' +
      '<span class="phase">' + esc(job.friendlyPhase) + '</span>' +
      '</button>';
  }).join('');
  Array.prototype.forEach.call(list.querySelectorAll('.job-row'), function (row) {
    row.addEventListener('click', function () {
      vscode.postMessage({ v: 1, type: 'getJob', payload: { id: row.dataset.id } });
    });
  });
}

function renderDetail(job) {
  selectedJobId = job.id;
  document.getElementById('detail-goal').textContent = job.goal || 'Untitled job';
  document.getElementById('detail-pill').textContent = job.friendlyStatus;
  document.getElementById('detail-pill').className = 'pill ' + pillClass(job);
  document.getElementById('detail-role').textContent = job.role || '';
  document.getElementById('detail-status').textContent =
    job.friendlyPhase + ' · ' + (job.updatedAt || '');
  var checkpoint = document.getElementById('detail-checkpoint');
  if (job.lastCheckpoint) {
    checkpoint.hidden = false;
    checkpoint.textContent = 'Latest: ' + job.lastCheckpoint.summary;
  } else {
    checkpoint.hidden = true;
  }
  var waiting = document.getElementById('detail-waiting');
  if (job.awaiting) {
    waiting.hidden = false;
    waiting.textContent = 'Waiting for approval…';
  } else {
    waiting.hidden = true;
  }
  var step = job.progressStep;
  var html = '';
  for (var i = 0; i < PHASES.length; i += 1) {
    var cls = i < step ? 'done' : i === step ? 'current' : 'todo';
    html += '<li class="' + cls + '"><span class="dot"></span>' + esc(PHASES[i]) + '</li>';
  }
  document.getElementById('detail-timeline').innerHTML = html;
  var blocked = document.getElementById('blocked');
  if (job.blockedDecision) {
    blocked.hidden = false;
    document.getElementById('blocked-text').textContent = job.blockedDecision;
    document.getElementById('blocked-when').textContent = job.blockedAt
      ? 'Since ' + job.blockedAt
      : '';
  } else {
    blocked.hidden = true;
  }
  document.getElementById('detail').hidden = false;
}

function showError(message) {
  var errorEl = document.getElementById('error');
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function renderPresets(presets) {
  var el = document.getElementById('presets');
  if (!presets || !presets.length) {
    el.innerHTML = '<p class="empty">No presets available.</p>';
    return;
  }
  el.innerHTML = presets.map(function (preset) {
    return '<button class="preset" data-id="' + esc(preset.id) + '">' +
      '<strong>' + esc(preset.title) + '</strong>' +
      '<span>' + esc(preset.description) + '</span></button>';
  }).join('');
  Array.prototype.forEach.call(el.querySelectorAll('.preset'), function (button) {
    button.addEventListener('click', function () {
      selectedPreset = button.dataset.id;
      Array.prototype.forEach.call(el.querySelectorAll('.preset'), function (other) {
        other.classList.toggle('selected', other === button);
      });
      document.getElementById('start-btn').disabled = false;
    });
  });
}

document.getElementById('start-btn').addEventListener('click', function () {
  var goal = document.getElementById('goal').value;
  if (!selectedPreset || !goal.trim()) return;
  var button = document.getElementById('start-btn');
  button.disabled = true;
  var status = document.getElementById('start-status');
  status.hidden = false;
  status.textContent = 'Starting…';
  vscode.postMessage({ v: 1, type: 'startJob', payload: { preset: selectedPreset, goal: goal } });
});

function resetStart() {
  document.getElementById('start-btn').disabled = !selectedPreset;
  var status = document.getElementById('start-status');
  status.hidden = true;
  status.textContent = '';
}

function showToast(message) {
  var toast = document.getElementById('toast');
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    toast.hidden = true;
  }, 3000);
}

function renderOnboarding(text) {
  var el = document.getElementById('onboarding');
  var list = document.getElementById('onboarding-list');
  list.innerHTML = text.map(function (line) {
    return '<li>' + esc(line) + '</li>';
  }).join('');
  el.hidden = false;
}

document.getElementById('blocked-copy').addEventListener('click', function () {
  if (selectedJobId) {
    vscode.postMessage({ v: 1, type: 'copyJobDetails', payload: { id: selectedJobId } });
  }
});

document.getElementById('onboarding-dismiss').addEventListener('click', function () {
  document.getElementById('onboarding').hidden = true;
  vscode.postMessage({ v: 1, type: 'dismissOnboarding', payload: {} });
});

window.addEventListener('message', function (event) {
  var message = event.data;
  if (typeof message === 'string') {
    try {
      message = JSON.parse(message);
    } catch (parseError) {
      return;
    }
  }
  if (!message || typeof message !== 'object') return;
  if (message.type === 'jobsUpdated') {
    document.getElementById('error').hidden = true;
    renderJobs(message.payload.jobs, message.payload.notice);
    if (!message.payload.jobs.length) document.getElementById('detail').hidden = true;
  } else if (message.type === 'jobDetail') {
    document.getElementById('error').hidden = true;
    renderDetail(message.payload);
  } else if (message.type === 'presets') {
    presetsLoaded = true;
    renderPresets(message.payload.presets);
  } else if (message.type === 'jobStarted') {
    var status = document.getElementById('start-status');
    status.hidden = false;
    status.textContent = 'Job started. Track it in the list below.';
    document.getElementById('goal').value = '';
    resetStart();
    vscode.postMessage({ v: 1, type: 'listJobs', payload: {} });
  } else if (message.type === 'onboarding') {
    renderOnboarding(message.payload.text);
  } else if (message.type === 'notice') {
    showToast(message.payload.message);
  } else if (message.type === 'error') {
    showError(message.payload.message);
    resetStart();
  }
});

var presetsLoaded = false;
function requestPresets() {
  if (presetsLoaded) return;
  vscode.postMessage({ v: 1, type: 'listPresets', payload: {} });
}
requestPresets();
setTimeout(requestPresets, 250);
setTimeout(requestPresets, 1000);
setTimeout(requestPresets, 2500);

vscode.postMessage({ v: 1, type: 'listJobs', payload: {} });`;
}

module.exports = { panelScript };
