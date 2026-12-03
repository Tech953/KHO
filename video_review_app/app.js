const APP_NAME = 'ClipScope';
const APP_VERSION = '1.0.0';
const REPORT_FORMAT = 'clipscope-report';
const REPORT_VERSION = '1.0.0';
const HISTORY_KEY = 'clipscope-reports';
const HISTORY_LIMIT = 50;

function newReportId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `rep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const scopeRules = [
  { id: 'newImagery', label: 'AI-generated new imagery or footage' },
  { id: 'retouch', label: 'Retouching or relighting' },
  { id: 'greenscreen', label: 'Greenscreen or background replacement' },
  { id: 'color', label: 'Color grading, filters, or LUTs' },
  { id: 'titleAnim', label: 'Generated title animations' },
  { id: 'addedAudio', label: 'Added music or audio not present in source clips' }
];

const forbiddenPatterns = [
  ['AI-generated new imagery or footage', /\b(generate|create|synthesize|ai[- ]?generate).{0,30}\b(image|imagery|footage|scene|shot|b[- ]?roll)\b/i],
  ['Retouching or relighting', /\b(retouch|relight|beauty pass|skin smooth|remove blemish|lighting correction)\b/i],
  ['Greenscreen or background replacement', /\b(green ?screen|chroma key|replace (the )?background|background replacement|remove background)\b/i],
  ['Color grading, filters, or LUTs', /\b(color grade|colour grade|grading|filter|lut|look-up table)\b/i],
  ['Generated title animations', /\b(animated title|title animation|generate(d)? title)\b/i],
  ['Added music/audio not from source clips', /\b(add|insert|generate|compose).{0,20}\b(music|song|soundtrack|sfx|sound effect|voiceover|voice-over|audio)\b/i]
];

const defaultCriteria = [
  { name: 'Cutting and ordering', weight: 25, score: 0, evidence: 'Clip refs / timestamps', notes: '' },
  { name: 'Framing and motion (zoom/crop/pan only)', weight: 15, score: 0, evidence: 'Timestamps', notes: '' },
  { name: 'Time changes (slow-motion/time-lapse only)', weight: 15, score: 0, evidence: 'Timestamps', notes: '' },
  { name: 'Transitions', weight: 15, score: 0, evidence: 'Timestamps', notes: '' },
  { name: 'Text / caption overlays', weight: 15, score: 0, evidence: 'Timestamps', notes: '' },
  { name: 'Original clip audio handling', weight: 15, score: 0, evidence: 'Clip refs / timestamps', notes: '' }
];

const state = {
  clips: [], editedVideoName: '', editedVideoFile: null, editedVideoUrl: null, rubric: structuredClone(defaultCriteria), capturedStart: null, capturedEnd: null,
  // One stable id per evaluation: export, preview, and history-save of the
  // same project all share it, so a report keeps its identity.
  reportId: newReportId()
};

const $ = id => document.getElementById(id);
const els = {
  category: $('category'), prompt: $('prompt'), promptLint: $('promptLint'), rawClips: $('rawClips'),
  clipList: $('clipList'), editedVideo: $('editedVideo'), videoPlayer: $('videoPlayer'),
  setStart: $('setStart'), setEnd: $('setEnd'), timeCapture: $('timeCapture'), scopeRules: $('scopeRules'),
  manualUnknownViolation: $('manualUnknownViolation'), violationNotes: $('violationNotes'), scopeResult: $('scopeResult'),
  rubric: $('rubric'), weightTotal: $('weightTotal'), overallNotes: $('overallNotes'), finalScore: $('finalScore'),
  finalStatus: $('finalStatus'), checklist: $('checklist'), projectStatus: $('projectStatus'),
  reportView: $('reportView'), reportDoc: $('reportDoc'), reportHistory: $('reportHistory'),
  gifWidth: $('gifWidth'), gifFps: $('gifFps'), makeGif: $('makeGif'), gifProgress: $('gifProgress'), gifStatus: $('gifStatus')
};

function fmtTime(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return '—';
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${m}:${rem}`;
}

function renderScopeRules() {
  els.scopeRules.innerHTML = scopeRules.map(r => `
    <label class="scope-rule">
      <input type="checkbox" data-scope-id="${r.id}">
      <span><strong>${r.label}</strong><br><small>Check only if observed in the generated edit.</small></span>
    </label>
  `).join('');
  document.querySelectorAll('[data-scope-id]').forEach(x => x.addEventListener('change', updateAll));
}

function lintPrompt() {
  const text = els.prompt.value.trim();
  if (!text) {
    els.promptLint.className = 'notice neutral';
    els.promptLint.textContent = 'No prompt entered yet.';
    return [];
  }
  const hits = forbiddenPatterns.filter(([, rx]) => rx.test(text)).map(([name]) => name);
  if (hits.length) {
    els.promptLint.className = 'notice bad';
    els.promptLint.textContent = `Potentially out of scope: ${hits.join('; ')}. Revise the prompt before using it.`;
  } else {
    els.promptLint.className = 'notice good';
    els.promptLint.textContent = 'Prompt passes the prototype scope-language check.';
  }
  return hits;
}

function renderClips() {
  if (!state.clips.length) {
    els.clipList.className = 'clip-list empty';
    els.clipList.textContent = 'No raw clips selected.';
    return;
  }
  els.clipList.className = 'clip-list';
  els.clipList.innerHTML = state.clips.map((c, i) => `
    <div class="clip-item"><div><strong>Clip ${i+1}</strong> — ${c.name}</div><div class="clip-meta">${(c.size/1024/1024).toFixed(1)} MB</div></div>
  `).join('');
}

function renderRubric() {
  els.rubric.innerHTML = state.rubric.map((r, i) => `
    <div class="criterion" data-index="${i}">
      <div class="criterion-grid">
        <label>Criterion
          <input data-field="name" value="${escapeHtml(r.name)}" />
        </label>
        <label>Weight %
          <input data-field="weight" type="number" min="0" max="100" step="1" value="${r.weight}" />
        </label>
        <label>Score / 100
          <input data-field="score" type="number" min="0" max="100" step="1" value="${r.score}" />
        </label>
      </div>
      <label>Evidence (clip numbers / real timestamps)
        <input data-field="evidence" value="${escapeHtml(r.evidence || '')}" />
      </label>
      <label>Notes
        <textarea data-field="notes" rows="2">${escapeHtml(r.notes || '')}</textarea>
      </label>
      <button type="button" class="remove" data-remove="${i}">Remove criterion</button>
    </div>
  `).join('');

  els.rubric.querySelectorAll('[data-field]').forEach(input => {
    input.addEventListener('input', e => {
      const idx = Number(e.target.closest('.criterion').dataset.index);
      const field = e.target.dataset.field;
      let value = e.target.value;
      if (field === 'weight' || field === 'score') value = Math.max(0, Math.min(100, Number(value) || 0));
      state.rubric[idx][field] = value;
      updateAll(false);
    });
  });
  els.rubric.querySelectorAll('[data-remove]').forEach(btn => btn.addEventListener('click', () => {
    state.rubric.splice(Number(btn.dataset.remove), 1);
    renderRubric(); updateAll(false);
  }));
}

function scopeViolationsDetail() {
  const checked = [...document.querySelectorAll('[data-scope-id]:checked')].map(x => {
    const rule = scopeRules.find(r => r.id === x.dataset.scopeId);
    return rule ? { id: rule.id, label: rule.label } : null;
  }).filter(Boolean);
  if (els.manualUnknownViolation.checked) checked.push({ id: 'other', label: 'Other out-of-scope behavior observed' });
  return checked;
}

function scopeViolations() {
  return scopeViolationsDetail().map(v => v.label);
}

function computeScore() {
  const violations = scopeViolations();
  if (violations.length) return { score: 0, autoFail: true, violations };
  const totalWeight = state.rubric.reduce((a, r) => a + Number(r.weight || 0), 0);
  if (Math.round(totalWeight * 100) / 100 !== 100) return { score: null, autoFail: false, violations: [] };
  const weighted = state.rubric.reduce((a, r) => a + (Number(r.weight || 0) * Number(r.score || 0) / 100), 0);
  return { score: Math.round(weighted * 10) / 10, autoFail: false, violations: [] };
}

function completion() {
  const weightTotal = state.rubric.reduce((a,r)=>a+Number(r.weight||0),0);
  const rubricComplete = state.rubric.length > 0 && Math.round(weightTotal*100)/100 === 100 && state.rubric.every(r => r.name.trim() && r.evidence.trim());
  return [
    ['A chosen video category', !!els.category.value.trim()],
    ['Raw source footage: multiple clips or one long clip', state.clips.length > 0],
    ['A natural-language editing prompt', !!els.prompt.value.trim()],
    ['A finalized grading rubric: corrected by you', rubricComplete],
    ['A scored evaluation of the AI edit, with written notes', !!state.editedVideoName && !!els.overallNotes.value.trim()]
  ];
}

function updateAll(runLint = true) {
  if (runLint) lintPrompt();
  const violations = scopeViolations();
  if (violations.length) {
    els.scopeResult.className = 'notice bad';
    els.scopeResult.textContent = `Automatic fail: ${violations.join('; ')}`;
  } else {
    els.scopeResult.className = 'notice good';
    els.scopeResult.textContent = 'No prohibited edit operation has been marked.';
  }

  const weightTotal = state.rubric.reduce((a, r) => a + Number(r.weight || 0), 0);
  els.weightTotal.textContent = `${Math.round(weightTotal*100)/100}%`;
  els.weightTotal.style.color = Math.round(weightTotal*100)/100 === 100 ? '#214d1e' : '#8a1d1d';

  const result = computeScore();
  if (result.autoFail) {
    els.finalScore.textContent = '0';
    els.finalStatus.textContent = 'AUTO-FAIL';
    els.finalStatus.className = 'pill fail';
  } else if (result.score == null) {
    els.finalScore.textContent = '—';
    els.finalStatus.textContent = 'Fix weights';
    els.finalStatus.className = 'pill';
  } else {
    els.finalScore.textContent = result.score.toFixed(1);
    els.finalStatus.textContent = 'Scored';
    els.finalStatus.className = 'pill pass';
  }

  const items = completion();
  els.checklist.innerHTML = items.map(([label, done]) => `<div class="check-item"><span class="checkmark ${done?'done':''}">${done?'✓':''}</span><span>${label}</span></div>`).join('');
  const doneCount = items.filter(([,d])=>d).length;
  els.projectStatus.textContent = `${doneCount}/5 complete`;
  els.projectStatus.className = `pill ${doneCount===5 ? 'pass' : ''}`;
}

/**
 * ClipScope report schema (reportVersion 1.0.0).
 *
 * Top-level fields kept from the 0.1.0 export, unchanged in shape, so older
 * readers keep working: app, version, exportedAt, category, editingPrompt,
 * rawClips, editedVideo, capturedRange, scope.violations (string labels),
 * rubric (plain criterion array), evaluation, checklist.
 *
 * New in 1.0.0: reportFormat, reportVersion, reportId, project metadata,
 * deliverables (all five workflow steps with completion state), promptAnalysis,
 * scope.outcome + scope.violationsDetail, rubricSummary (weights, weighted
 * contributions, computed score), and formatted capture times.
 */
function buildReport() {
  const result = computeScore();
  const weightTotal = state.rubric.reduce((a, r) => a + Number(r.weight || 0), 0);
  const lintHits = lintPrompt();
  const category = els.category.value.trim();
  const deliverables = completion().map(([label, complete], i) => ({
    id: ['category', 'rawClips', 'editingPrompt', 'rubric', 'evaluation'][i],
    label, complete
  }));
  const criteria = state.rubric.map(r => ({
    name: r.name, weight: Number(r.weight || 0), score: Number(r.score || 0),
    weightedContribution: Math.round(Number(r.weight || 0) * Number(r.score || 0) / 100 * 10) / 10,
    evidence: r.evidence || '', notes: r.notes || ''
  }));
  return {
    reportFormat: REPORT_FORMAT,
    reportVersion: REPORT_VERSION,
    app: APP_NAME,
    version: APP_VERSION,
    reportId: state.reportId,
    exportedAt: new Date().toISOString(),
    project: {
      title: category ? `ClipScope — ${category}` : 'Untitled ClipScope project',
      category: category || null
    },
    deliverables,
    category,
    editingPrompt: els.prompt.value.trim(),
    promptAnalysis: { prompt: els.prompt.value.trim(), lintHits, passed: lintHits.length === 0 },
    rawClips: state.clips.map((c, i) => ({ clipNumber: i + 1, name: c.name, sizeBytes: c.size, type: c.type })),
    editedVideo: state.editedVideoName || null,
    capturedRange: {
      startSeconds: state.capturedStart, endSeconds: state.capturedEnd,
      startFormatted: fmtTime(state.capturedStart), endFormatted: fmtTime(state.capturedEnd)
    },
    scope: {
      outcome: result.autoFail ? 'fail' : 'pass',
      autoFail: result.autoFail,
      violations: result.violations,
      violationsDetail: scopeViolationsDetail(),
      notes: els.violationNotes.value.trim()
    },
    rubric: state.rubric,
    rubricSummary: {
      weightTotal: Math.round(weightTotal * 100) / 100,
      weightsValid: Math.round(weightTotal * 100) / 100 === 100,
      criteria,
      score: result.score,
      scored: result.score != null && !result.autoFail
    },
    evaluation: { score: result.score, notes: els.overallNotes.value.trim() },
    checklist: completion().map(([label, complete]) => ({ label, complete }))
  };
}

function projectData() {
  return buildReport();
}

function saveLocal() {
  localStorage.setItem('clipscope-project', JSON.stringify({
    category: els.category.value, prompt: els.prompt.value, editedVideoName: state.editedVideoName,
    violationNotes: els.violationNotes.value, overallNotes: els.overallNotes.value,
    rubric: state.rubric, scopeIds: [...document.querySelectorAll('[data-scope-id]:checked')].map(x=>x.dataset.scopeId),
    manualUnknownViolation: els.manualUnknownViolation.checked,
    capturedStart: state.capturedStart, capturedEnd: state.capturedEnd
  }));
  alert('Project fields saved locally. Video files themselves are not stored by the browser.');
}

function applyProjectFields(p) {
  if (p.reportId) state.reportId = p.reportId;
  els.category.value = p.category || ''; els.prompt.value = p.prompt || ''; els.violationNotes.value = p.violationNotes || '';
  els.overallNotes.value = p.overallNotes || ''; state.rubric = p.rubric?.length ? p.rubric : structuredClone(defaultCriteria);
  state.editedVideoName = p.editedVideoName || ''; state.capturedStart = p.capturedStart ?? null; state.capturedEnd = p.capturedEnd ?? null;
  renderRubric();
  document.querySelectorAll('[data-scope-id]').forEach(x => { x.checked = false; });
  (p.scopeIds || []).forEach(id => { const x = document.querySelector(`[data-scope-id="${id}"]`); if (x) x.checked = true; });
  els.manualUnknownViolation.checked = !!p.manualUnknownViolation;
  els.timeCapture.textContent = `Start ${fmtTime(state.capturedStart)} / End ${fmtTime(state.capturedEnd)}`;
  updateAll();
}

function loadLocal() {
  const raw = localStorage.getItem('clipscope-project');
  if (!raw) return;
  try { applyProjectFields(JSON.parse(raw)); } catch {}
}

function exportJson() {
  const blob = new Blob([JSON.stringify(projectData(), null, 2)], {type:'application/json'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `clipscope-report-${new Date().toISOString().slice(0,10)}.json`; a.click();
  URL.revokeObjectURL(a.href);
}

function downloadReportJson(report, filename) {
  const blob = new Blob([JSON.stringify(report, null, 2)], {type:'application/json'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = filename; a.click();
  URL.revokeObjectURL(a.href);
}

/* ---- Printable report view + preview ---- */

function renderReportView() {
  const r = buildReport();
  const date = new Date(r.exportedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const statusText = r.scope.outcome === 'fail' ? 'AUTOMATIC FAIL' : (r.rubricSummary.scored ? `Scored — ${r.evaluation.score.toFixed(1)} / 100` : 'Not yet scored');
  const statusClass = r.scope.outcome === 'fail' ? 'fail' : (r.rubricSummary.scored ? 'pass' : '');
  const rows = r.rubricSummary.criteria.map(c => `
    <tr>
      <td>${escapeHtml(c.name) || '—'}</td>
      <td class="num">${c.weight}%</td>
      <td class="num">${c.score}</td>
      <td class="num">${c.weightedContribution.toFixed(1)}</td>
      <td>${escapeHtml(c.evidence) || '—'}</td>
      <td>${escapeHtml(c.notes) || '—'}</td>
    </tr>`).join('');
  const clips = r.rawClips.length
    ? r.rawClips.map(c => `<li>Clip ${c.clipNumber} — ${escapeHtml(c.name)} (${(c.sizeBytes / 1024 / 1024).toFixed(1)} MB)</li>`).join('')
    : '<li>No raw clips recorded.</li>';
  const violations = r.scope.violations.length
    ? `<ul>${r.scope.violations.map(v => `<li>${escapeHtml(v)}</li>`).join('')}</ul>`
    : '<p>No prohibited operation was marked.</p>';
  const checks = r.deliverables.map(d => `<li class="${d.complete ? 'done' : ''}">${d.complete ? '✓' : '○'} ${escapeHtml(d.label)}</li>`).join('');
  els.reportDoc.innerHTML = `
    <div class="report-doc">
      <header class="report-header">
        <div>
          <p class="report-kicker">ClipScope — Video Edit Analysis &amp; Rating</p>
          <h1>${escapeHtml(r.project.title)}</h1>
          <p class="muted">Category: ${escapeHtml(r.project.category || '—')} &nbsp;·&nbsp; Report ID: ${escapeHtml(r.reportId)} &nbsp;·&nbsp; ${escapeHtml(date)}</p>
        </div>
        <div class="pill ${statusClass}">${statusText}</div>
      </header>

      <section class="report-section">
        <h2>Workflow deliverables</h2>
        <ul class="report-checks">${checks}</ul>
      </section>

      <section class="report-section">
        <h2>1 · Project setup</h2>
        <p><strong>Category:</strong> ${escapeHtml(r.category) || '—'}</p>
        <p><strong>Editing prompt:</strong></p>
        <blockquote>${escapeHtml(r.editingPrompt) || '—'}</blockquote>
        <p><strong>Prompt scope check:</strong> ${r.promptAnalysis.passed ? 'Passed — no prohibited language detected.' : `Flagged: ${escapeHtml(r.promptAnalysis.lintHits.join('; '))}`}</p>
      </section>

      <section class="report-section">
        <h2>2 · Raw source footage</h2>
        <ul>${clips}</ul>
      </section>

      <section class="report-section">
        <h2>3 · Generated edit</h2>
        <p><strong>Edited video:</strong> ${escapeHtml(r.editedVideo) || '—'}</p>
        <p><strong>Captured range:</strong> ${escapeHtml(r.capturedRange.startFormatted)} – ${escapeHtml(r.capturedRange.endFormatted)}</p>
      </section>

      <section class="report-section">
        <h2>4 · Scope gate — ${r.scope.outcome === 'fail' ? 'AUTOMATIC FAIL' : 'PASS'}</h2>
        ${violations}
        ${r.scope.notes ? `<p><strong>Violation notes:</strong> ${escapeHtml(r.scope.notes)}</p>` : ''}
      </section>

      <section class="report-section">
        <h2>5 · Weighted rubric</h2>
        <table class="report-table">
          <thead><tr><th>Criterion</th><th>Weight</th><th>Score / 100</th><th>Weighted</th><th>Evidence</th><th>Notes</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td><strong>Total</strong></td><td class="num"><strong>${r.rubricSummary.weightTotal}%</strong></td><td></td><td class="num"><strong>${r.rubricSummary.scored ? r.evaluation.score.toFixed(1) : '—'}</strong></td><td colspan="2">${r.rubricSummary.weightsValid ? '' : 'Weights must total 100% to score.'}</td></tr></tfoot>
        </table>
      </section>

      <section class="report-section">
        <h2>Evaluation notes</h2>
        <blockquote>${escapeHtml(r.evaluation.notes) || '—'}</blockquote>
      </section>

      <footer class="report-footer">
        Generated by ClipScope ${APP_VERSION} · Report format ${REPORT_FORMAT} ${REPORT_VERSION} · Local-first: no data leaves this browser.
      </footer>
    </div>`;
  return r;
}

function showReportPreview() {
  renderReportView();
  els.reportView.hidden = false;
  els.reportView.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function hideReportPreview() {
  els.reportView.hidden = true;
}

function printReport() {
  renderReportView();
  els.reportView.hidden = false;
  document.body.classList.add('printing-report');
  window.print();
}
window.addEventListener('afterprint', () => {
  document.body.classList.remove('printing-report');
});

/* ---- Report history (localStorage, local-first) ---- */

function readHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function writeHistory(list) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_LIMIT)));
}

function saveReportToHistory() {
  const report = buildReport();
  const entry = {
    id: report.reportId,
    savedAt: report.exportedAt,
    title: report.project.title,
    category: report.project.category,
    score: report.evaluation.score,
    autoFail: report.scope.autoFail,
    report
  };
  const list = readHistory().filter(e => e.id !== entry.id);
  list.unshift(entry);
  writeHistory(list);
  renderHistory();
  alert(`Report saved to history (${list.length} saved).`);
}

function renderHistory() {
  const list = readHistory();
  if (!list.length) {
    els.reportHistory.innerHTML = '<p class="muted">No saved reports yet. Complete an evaluation and use “Save report to history”.</p>';
    return;
  }
  els.reportHistory.innerHTML = list.map(e => {
    const date = new Date(e.savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const status = e.autoFail ? 'AUTO-FAIL' : (e.score != null ? `${Number(e.score).toFixed(1)} / 100` : 'Not scored');
    return `
    <div class="history-item" data-history-id="${escapeHtml(e.id)}">
      <div class="history-meta">
        <strong>${escapeHtml(e.title)}</strong>
        <span class="muted">${escapeHtml(date)} · ${status}</span>
      </div>
      <div class="history-actions">
        <button type="button" data-history-load="${escapeHtml(e.id)}">Load</button>
        <button type="button" data-history-export="${escapeHtml(e.id)}">Export JSON</button>
        <button type="button" class="danger" data-history-delete="${escapeHtml(e.id)}">Delete</button>
      </div>
    </div>`;
  }).join('');
  els.reportHistory.querySelectorAll('[data-history-load]').forEach(btn => btn.addEventListener('click', () => loadReportFromHistory(btn.dataset.historyLoad)));
  els.reportHistory.querySelectorAll('[data-history-export]').forEach(btn => btn.addEventListener('click', () => exportHistoryReport(btn.dataset.historyExport)));
  els.reportHistory.querySelectorAll('[data-history-delete]').forEach(btn => btn.addEventListener('click', () => deleteHistoryReport(btn.dataset.historyDelete)));
}

function loadReportFromHistory(id) {
  const entry = readHistory().find(e => e.id === id);
  if (!entry) return;
  const r = entry.report;
  applyProjectFields({
    reportId: entry.id,
    category: r.category || '',
    prompt: r.editingPrompt || '',
    violationNotes: r.scope?.notes || '',
    overallNotes: r.evaluation?.notes || '',
    rubric: r.rubric,
    scopeIds: (r.scope?.violationsDetail || []).map(v => v.id).filter(x => x !== 'other'),
    manualUnknownViolation: (r.scope?.violationsDetail || []).some(v => v.id === 'other'),
    editedVideoName: r.editedVideo || '',
    capturedStart: r.capturedRange?.startSeconds ?? null,
    capturedEnd: r.capturedRange?.endSeconds ?? null
  });
  hideReportPreview();
  alert('Report loaded into the editor. Note: video files are not stored, so re-select the raw clips and the generated edit if you need them.');
  document.querySelector('.layout')?.scrollIntoView?.({ behavior: 'smooth' });
}

function exportHistoryReport(id) {
  const entry = readHistory().find(e => e.id === id);
  if (!entry) return;
  downloadReportJson(entry.report, `clipscope-report-${entry.savedAt.slice(0, 10)}-${entry.id.slice(0, 8)}.json`);
}

function deleteHistoryReport(id) {
  if (!confirm('Delete this saved report?')) return;
  writeHistory(readHistory().filter(e => e.id !== id));
  renderHistory();
}

function escapeHtml(str) {
  return String(str).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}

renderScopeRules(); renderRubric(); loadLocal(); renderClips(); renderHistory(); updateAll();

els.category.addEventListener('input', updateAll);
els.prompt.addEventListener('input', updateAll);
els.overallNotes.addEventListener('input', updateAll);
els.violationNotes.addEventListener('input', updateAll);
els.manualUnknownViolation.addEventListener('change', updateAll);

els.rawClips.addEventListener('change', e => {
  state.clips = [...e.target.files].map(f => ({name:f.name,size:f.size,type:f.type}));
  renderClips(); updateAll();
});

els.editedVideo.addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  state.editedVideoName = file.name;
  state.editedVideoFile = file;
  if (state.editedVideoUrl) URL.revokeObjectURL(state.editedVideoUrl);
  state.editedVideoUrl = URL.createObjectURL(file);
  els.videoPlayer.src = state.editedVideoUrl;
  els.videoPlayer.style.display = 'block';
  updateAll();
});

els.setStart.addEventListener('click', () => {
  state.capturedStart = els.videoPlayer.currentTime || 0;
  els.timeCapture.textContent = `Start ${fmtTime(state.capturedStart)} / End ${fmtTime(state.capturedEnd)}`;
});
els.setEnd.addEventListener('click', () => {
  state.capturedEnd = els.videoPlayer.currentTime || 0;
  els.timeCapture.textContent = `Start ${fmtTime(state.capturedStart)} / End ${fmtTime(state.capturedEnd)}`;
});


/* ---- Local GIF export (gif.js, vendored; worker source is bundled into a Blob
   so the feature also works when index.html is opened directly via file://). ---- */
const GIF_WORKER_SOURCE = "// gif.worker.js 0.2.0 - https://github.com/jnordberg/gif.js\n(function e(t,n,r){function s(o,u){if(!n[o]){if(!t[o]){var a=typeof require==\"function\"&&require;if(!u&&a)return a(o,!0);if(i)return i(o,!0);var f=new Error(\"Cannot find module '\"+o+\"'\");throw f.code=\"MODULE_NOT_FOUND\",f}var l=n[o]={exports:{}};t[o][0].call(l.exports,function(e){var n=t[o][1][e];return s(n?n:e)},l,l.exports,e,t,n,r)}return n[o].exports}var i=typeof require==\"function\"&&require;for(var o=0;o<r.length;o++)s(r[o]);return s})({1:[function(require,module,exports){var NeuQuant=require(\"./TypedNeuQuant.js\");var LZWEncoder=require(\"./LZWEncoder.js\");function ByteArray(){this.page=-1;this.pages=[];this.newPage()}ByteArray.pageSize=4096;ByteArray.charMap={};for(var i=0;i<256;i++)ByteArray.charMap[i]=String.fromCharCode(i);ByteArray.prototype.newPage=function(){this.pages[++this.page]=new Uint8Array(ByteArray.pageSize);this.cursor=0};ByteArray.prototype.getData=function(){var rv=\"\";for(var p=0;p<this.pages.length;p++){for(var i=0;i<ByteArray.pageSize;i++){rv+=ByteArray.charMap[this.pages[p][i]]}}return rv};ByteArray.prototype.writeByte=function(val){if(this.cursor>=ByteArray.pageSize)this.newPage();this.pages[this.page][this.cursor++]=val};ByteArray.prototype.writeUTFBytes=function(string){for(var l=string.length,i=0;i<l;i++)this.writeByte(string.charCodeAt(i))};ByteArray.prototype.writeBytes=function(array,offset,length){for(var l=length||array.length,i=offset||0;i<l;i++)this.writeByte(array[i])};function GIFEncoder(width,height){this.width=~~width;this.height=~~height;this.transparent=null;this.transIndex=0;this.repeat=-1;this.delay=0;this.image=null;this.pixels=null;this.indexedPixels=null;this.colorDepth=null;this.colorTab=null;this.neuQuant=null;this.usedEntry=new Array;this.palSize=7;this.dispose=-1;this.firstFrame=true;this.sample=10;this.dither=false;this.globalPalette=false;this.out=new ByteArray}GIFEncoder.prototype.setDelay=function(milliseconds){this.delay=Math.round(milliseconds/10)};GIFEncoder.prototype.setFrameRate=function(fps){this.delay=Math.round(100/fps)};GIFEncoder.prototype.setDispose=function(disposalCode){if(disposalCode>=0)this.dispose=disposalCode};GIFEncoder.prototype.setRepeat=function(repeat){this.repeat=repeat};GIFEncoder.prototype.setTransparent=function(color){this.transparent=color};GIFEncoder.prototype.addFrame=function(imageData){this.image=imageData;this.colorTab=this.globalPalette&&this.globalPalette.slice?this.globalPalette:null;this.getImagePixels();this.analyzePixels();if(this.globalPalette===true)this.globalPalette=this.colorTab;if(this.firstFrame){this.writeLSD();this.writePalette();if(this.repeat>=0){this.writeNetscapeExt()}}this.writeGraphicCtrlExt();this.writeImageDesc();if(!this.firstFrame&&!this.globalPalette)this.writePalette();this.writePixels();this.firstFrame=false};GIFEncoder.prototype.finish=function(){this.out.writeByte(59)};GIFEncoder.prototype.setQuality=function(quality){if(quality<1)quality=1;this.sample=quality};GIFEncoder.prototype.setDither=function(dither){if(dither===true)dither=\"FloydSteinberg\";this.dither=dither};GIFEncoder.prototype.setGlobalPalette=function(palette){this.globalPalette=palette};GIFEncoder.prototype.getGlobalPalette=function(){return this.globalPalette&&this.globalPalette.slice&&this.globalPalette.slice(0)||this.globalPalette};GIFEncoder.prototype.writeHeader=function(){this.out.writeUTFBytes(\"GIF89a\")};GIFEncoder.prototype.analyzePixels=function(){if(!this.colorTab){this.neuQuant=new NeuQuant(this.pixels,this.sample);this.neuQuant.buildColormap();this.colorTab=this.neuQuant.getColormap()}if(this.dither){this.ditherPixels(this.dither.replace(\"-serpentine\",\"\"),this.dither.match(/-serpentine/)!==null)}else{this.indexPixels()}this.pixels=null;this.colorDepth=8;this.palSize=7;if(this.transparent!==null){this.transIndex=this.findClosest(this.transparent,true)}};GIFEncoder.prototype.indexPixels=function(imgq){var nPix=this.pixels.length/3;this.indexedPixels=new Uint8Array(nPix);var k=0;for(var j=0;j<nPix;j++){var index=this.findClosestRGB(this.pixels[k++]&255,this.pixels[k++]&255,this.pixels[k++]&255);this.usedEntry[index]=true;this.indexedPixels[j]=index}};GIFEncoder.prototype.ditherPixels=function(kernel,serpentine){var kernels={FalseFloydSteinberg:[[3/8,1,0],[3/8,0,1],[2/8,1,1]],FloydSteinberg:[[7/16,1,0],[3/16,-1,1],[5/16,0,1],[1/16,1,1]],Stucki:[[8/42,1,0],[4/42,2,0],[2/42,-2,1],[4/42,-1,1],[8/42,0,1],[4/42,1,1],[2/42,2,1],[1/42,-2,2],[2/42,-1,2],[4/42,0,2],[2/42,1,2],[1/42,2,2]],Atkinson:[[1/8,1,0],[1/8,2,0],[1/8,-1,1],[1/8,0,1],[1/8,1,1],[1/8,0,2]]};if(!kernel||!kernels[kernel]){throw\"Unknown dithering kernel: \"+kernel}var ds=kernels[kernel];var index=0,height=this.height,width=this.width,data=this.pixels;var direction=serpentine?-1:1;this.indexedPixels=new Uint8Array(this.pixels.length/3);for(var y=0;y<height;y++){if(serpentine)direction=direction*-1;for(var x=direction==1?0:width-1,xend=direction==1?width:0;x!==xend;x+=direction){index=y*width+x;var idx=index*3;var r1=data[idx];var g1=data[idx+1];var b1=data[idx+2];idx=this.findClosestRGB(r1,g1,b1);this.usedEntry[idx]=true;this.indexedPixels[index]=idx;idx*=3;var r2=this.colorTab[idx];var g2=this.colorTab[idx+1];var b2=this.colorTab[idx+2];var er=r1-r2;var eg=g1-g2;var eb=b1-b2;for(var i=direction==1?0:ds.length-1,end=direction==1?ds.length:0;i!==end;i+=direction){var x1=ds[i][1];var y1=ds[i][2];if(x1+x>=0&&x1+x<width&&y1+y>=0&&y1+y<height){var d=ds[i][0];idx=index+x1+y1*width;idx*=3;data[idx]=Math.max(0,Math.min(255,data[idx]+er*d));data[idx+1]=Math.max(0,Math.min(255,data[idx+1]+eg*d));data[idx+2]=Math.max(0,Math.min(255,data[idx+2]+eb*d))}}}}};GIFEncoder.prototype.findClosest=function(c,used){return this.findClosestRGB((c&16711680)>>16,(c&65280)>>8,c&255,used)};GIFEncoder.prototype.findClosestRGB=function(r,g,b,used){if(this.colorTab===null)return-1;if(this.neuQuant&&!used){return this.neuQuant.lookupRGB(r,g,b)}var c=b|g<<8|r<<16;var minpos=0;var dmin=256*256*256;var len=this.colorTab.length;for(var i=0,index=0;i<len;index++){var dr=r-(this.colorTab[i++]&255);var dg=g-(this.colorTab[i++]&255);var db=b-(this.colorTab[i++]&255);var d=dr*dr+dg*dg+db*db;if((!used||this.usedEntry[index])&&d<dmin){dmin=d;minpos=index}}return minpos};GIFEncoder.prototype.getImagePixels=function(){var w=this.width;var h=this.height;this.pixels=new Uint8Array(w*h*3);var data=this.image;var srcPos=0;var count=0;for(var i=0;i<h;i++){for(var j=0;j<w;j++){this.pixels[count++]=data[srcPos++];this.pixels[count++]=data[srcPos++];this.pixels[count++]=data[srcPos++];srcPos++}}};GIFEncoder.prototype.writeGraphicCtrlExt=function(){this.out.writeByte(33);this.out.writeByte(249);this.out.writeByte(4);var transp,disp;if(this.transparent===null){transp=0;disp=0}else{transp=1;disp=2}if(this.dispose>=0){disp=dispose&7}disp<<=2;this.out.writeByte(0|disp|0|transp);this.writeShort(this.delay);this.out.writeByte(this.transIndex);this.out.writeByte(0)};GIFEncoder.prototype.writeImageDesc=function(){this.out.writeByte(44);this.writeShort(0);this.writeShort(0);this.writeShort(this.width);this.writeShort(this.height);if(this.firstFrame||this.globalPalette){this.out.writeByte(0)}else{this.out.writeByte(128|0|0|0|this.palSize)}};GIFEncoder.prototype.writeLSD=function(){this.writeShort(this.width);this.writeShort(this.height);this.out.writeByte(128|112|0|this.palSize);this.out.writeByte(0);this.out.writeByte(0)};GIFEncoder.prototype.writeNetscapeExt=function(){this.out.writeByte(33);this.out.writeByte(255);this.out.writeByte(11);this.out.writeUTFBytes(\"NETSCAPE2.0\");this.out.writeByte(3);this.out.writeByte(1);this.writeShort(this.repeat);this.out.writeByte(0)};GIFEncoder.prototype.writePalette=function(){this.out.writeBytes(this.colorTab);var n=3*256-this.colorTab.length;for(var i=0;i<n;i++)this.out.writeByte(0)};GIFEncoder.prototype.writeShort=function(pValue){this.out.writeByte(pValue&255);this.out.writeByte(pValue>>8&255)};GIFEncoder.prototype.writePixels=function(){var enc=new LZWEncoder(this.width,this.height,this.indexedPixels,this.colorDepth);enc.encode(this.out)};GIFEncoder.prototype.stream=function(){return this.out};module.exports=GIFEncoder},{\"./LZWEncoder.js\":2,\"./TypedNeuQuant.js\":3}],2:[function(require,module,exports){var EOF=-1;var BITS=12;var HSIZE=5003;var masks=[0,1,3,7,15,31,63,127,255,511,1023,2047,4095,8191,16383,32767,65535];function LZWEncoder(width,height,pixels,colorDepth){var initCodeSize=Math.max(2,colorDepth);var accum=new Uint8Array(256);var htab=new Int32Array(HSIZE);var codetab=new Int32Array(HSIZE);var cur_accum,cur_bits=0;var a_count;var free_ent=0;var maxcode;var clear_flg=false;var g_init_bits,ClearCode,EOFCode;function char_out(c,outs){accum[a_count++]=c;if(a_count>=254)flush_char(outs)}function cl_block(outs){cl_hash(HSIZE);free_ent=ClearCode+2;clear_flg=true;output(ClearCode,outs)}function cl_hash(hsize){for(var i=0;i<hsize;++i)htab[i]=-1}function compress(init_bits,outs){var fcode,c,i,ent,disp,hsize_reg,hshift;g_init_bits=init_bits;clear_flg=false;n_bits=g_init_bits;maxcode=MAXCODE(n_bits);ClearCode=1<<init_bits-1;EOFCode=ClearCode+1;free_ent=ClearCode+2;a_count=0;ent=nextPixel();hshift=0;for(fcode=HSIZE;fcode<65536;fcode*=2)++hshift;hshift=8-hshift;hsize_reg=HSIZE;cl_hash(hsize_reg);output(ClearCode,outs);outer_loop:while((c=nextPixel())!=EOF){fcode=(c<<BITS)+ent;i=c<<hshift^ent;if(htab[i]===fcode){ent=codetab[i];continue}else if(htab[i]>=0){disp=hsize_reg-i;if(i===0)disp=1;do{if((i-=disp)<0)i+=hsize_reg;if(htab[i]===fcode){ent=codetab[i];continue outer_loop}}while(htab[i]>=0)}output(ent,outs);ent=c;if(free_ent<1<<BITS){codetab[i]=free_ent++;htab[i]=fcode}else{cl_block(outs)}}output(ent,outs);output(EOFCode,outs)}function encode(outs){outs.writeByte(initCodeSize);remaining=width*height;curPixel=0;compress(initCodeSize+1,outs);outs.writeByte(0)}function flush_char(outs){if(a_count>0){outs.writeByte(a_count);outs.writeBytes(accum,0,a_count);a_count=0}}function MAXCODE(n_bits){return(1<<n_bits)-1}function nextPixel(){if(remaining===0)return EOF;--remaining;var pix=pixels[curPixel++];return pix&255}function output(code,outs){cur_accum&=masks[cur_bits];if(cur_bits>0)cur_accum|=code<<cur_bits;else cur_accum=code;cur_bits+=n_bits;while(cur_bits>=8){char_out(cur_accum&255,outs);cur_accum>>=8;cur_bits-=8}if(free_ent>maxcode||clear_flg){if(clear_flg){maxcode=MAXCODE(n_bits=g_init_bits);clear_flg=false}else{++n_bits;if(n_bits==BITS)maxcode=1<<BITS;else maxcode=MAXCODE(n_bits)}}if(code==EOFCode){while(cur_bits>0){char_out(cur_accum&255,outs);cur_accum>>=8;cur_bits-=8}flush_char(outs)}}this.encode=encode}module.exports=LZWEncoder},{}],3:[function(require,module,exports){var ncycles=100;var netsize=256;var maxnetpos=netsize-1;var netbiasshift=4;var intbiasshift=16;var intbias=1<<intbiasshift;var gammashift=10;var gamma=1<<gammashift;var betashift=10;var beta=intbias>>betashift;var betagamma=intbias<<gammashift-betashift;var initrad=netsize>>3;var radiusbiasshift=6;var radiusbias=1<<radiusbiasshift;var initradius=initrad*radiusbias;var radiusdec=30;var alphabiasshift=10;var initalpha=1<<alphabiasshift;var alphadec;var radbiasshift=8;var radbias=1<<radbiasshift;var alpharadbshift=alphabiasshift+radbiasshift;var alpharadbias=1<<alpharadbshift;var prime1=499;var prime2=491;var prime3=487;var prime4=503;var minpicturebytes=3*prime4;function NeuQuant(pixels,samplefac){var network;var netindex;var bias;var freq;var radpower;function init(){network=[];netindex=new Int32Array(256);bias=new Int32Array(netsize);freq=new Int32Array(netsize);radpower=new Int32Array(netsize>>3);var i,v;for(i=0;i<netsize;i++){v=(i<<netbiasshift+8)/netsize;network[i]=new Float64Array([v,v,v,0]);freq[i]=intbias/netsize;bias[i]=0}}function unbiasnet(){for(var i=0;i<netsize;i++){network[i][0]>>=netbiasshift;network[i][1]>>=netbiasshift;network[i][2]>>=netbiasshift;network[i][3]=i}}function altersingle(alpha,i,b,g,r){network[i][0]-=alpha*(network[i][0]-b)/initalpha;network[i][1]-=alpha*(network[i][1]-g)/initalpha;network[i][2]-=alpha*(network[i][2]-r)/initalpha}function alterneigh(radius,i,b,g,r){var lo=Math.abs(i-radius);var hi=Math.min(i+radius,netsize);var j=i+1;var k=i-1;var m=1;var p,a;while(j<hi||k>lo){a=radpower[m++];if(j<hi){p=network[j++];p[0]-=a*(p[0]-b)/alpharadbias;p[1]-=a*(p[1]-g)/alpharadbias;p[2]-=a*(p[2]-r)/alpharadbias}if(k>lo){p=network[k--];p[0]-=a*(p[0]-b)/alpharadbias;p[1]-=a*(p[1]-g)/alpharadbias;p[2]-=a*(p[2]-r)/alpharadbias}}}function contest(b,g,r){var bestd=~(1<<31);var bestbiasd=bestd;var bestpos=-1;var bestbiaspos=bestpos;var i,n,dist,biasdist,betafreq;for(i=0;i<netsize;i++){n=network[i];dist=Math.abs(n[0]-b)+Math.abs(n[1]-g)+Math.abs(n[2]-r);if(dist<bestd){bestd=dist;bestpos=i}biasdist=dist-(bias[i]>>intbiasshift-netbiasshift);if(biasdist<bestbiasd){bestbiasd=biasdist;bestbiaspos=i}betafreq=freq[i]>>betashift;freq[i]-=betafreq;bias[i]+=betafreq<<gammashift}freq[bestpos]+=beta;bias[bestpos]-=betagamma;return bestbiaspos}function inxbuild(){var i,j,p,q,smallpos,smallval,previouscol=0,startpos=0;for(i=0;i<netsize;i++){p=network[i];smallpos=i;smallval=p[1];for(j=i+1;j<netsize;j++){q=network[j];if(q[1]<smallval){smallpos=j;smallval=q[1]}}q=network[smallpos];if(i!=smallpos){j=q[0];q[0]=p[0];p[0]=j;j=q[1];q[1]=p[1];p[1]=j;j=q[2];q[2]=p[2];p[2]=j;j=q[3];q[3]=p[3];p[3]=j}if(smallval!=previouscol){netindex[previouscol]=startpos+i>>1;for(j=previouscol+1;j<smallval;j++)netindex[j]=i;previouscol=smallval;startpos=i}}netindex[previouscol]=startpos+maxnetpos>>1;for(j=previouscol+1;j<256;j++)netindex[j]=maxnetpos}function inxsearch(b,g,r){var a,p,dist;var bestd=1e3;var best=-1;var i=netindex[g];var j=i-1;while(i<netsize||j>=0){if(i<netsize){p=network[i];dist=p[1]-g;if(dist>=bestd)i=netsize;else{i++;if(dist<0)dist=-dist;a=p[0]-b;if(a<0)a=-a;dist+=a;if(dist<bestd){a=p[2]-r;if(a<0)a=-a;dist+=a;if(dist<bestd){bestd=dist;best=p[3]}}}}if(j>=0){p=network[j];dist=g-p[1];if(dist>=bestd)j=-1;else{j--;if(dist<0)dist=-dist;a=p[0]-b;if(a<0)a=-a;dist+=a;if(dist<bestd){a=p[2]-r;if(a<0)a=-a;dist+=a;if(dist<bestd){bestd=dist;best=p[3]}}}}}return best}function learn(){var i;var lengthcount=pixels.length;var alphadec=30+(samplefac-1)/3;var samplepixels=lengthcount/(3*samplefac);var delta=~~(samplepixels/ncycles);var alpha=initalpha;var radius=initradius;var rad=radius>>radiusbiasshift;if(rad<=1)rad=0;for(i=0;i<rad;i++)radpower[i]=alpha*((rad*rad-i*i)*radbias/(rad*rad));var step;if(lengthcount<minpicturebytes){samplefac=1;step=3}else if(lengthcount%prime1!==0){step=3*prime1}else if(lengthcount%prime2!==0){step=3*prime2}else if(lengthcount%prime3!==0){step=3*prime3}else{step=3*prime4}var b,g,r,j;var pix=0;i=0;while(i<samplepixels){b=(pixels[pix]&255)<<netbiasshift;g=(pixels[pix+1]&255)<<netbiasshift;r=(pixels[pix+2]&255)<<netbiasshift;j=contest(b,g,r);altersingle(alpha,j,b,g,r);if(rad!==0)alterneigh(rad,j,b,g,r);pix+=step;if(pix>=lengthcount)pix-=lengthcount;i++;if(delta===0)delta=1;if(i%delta===0){alpha-=alpha/alphadec;radius-=radius/radiusdec;rad=radius>>radiusbiasshift;if(rad<=1)rad=0;for(j=0;j<rad;j++)radpower[j]=alpha*((rad*rad-j*j)*radbias/(rad*rad))}}}function buildColormap(){init();learn();unbiasnet();inxbuild()}this.buildColormap=buildColormap;function getColormap(){var map=[];var index=[];for(var i=0;i<netsize;i++)index[network[i][3]]=i;var k=0;for(var l=0;l<netsize;l++){var j=index[l];map[k++]=network[j][0];map[k++]=network[j][1];map[k++]=network[j][2]}return map}this.getColormap=getColormap;this.lookupRGB=inxsearch}module.exports=NeuQuant},{}],4:[function(require,module,exports){var GIFEncoder,renderFrame;GIFEncoder=require(\"./GIFEncoder.js\");renderFrame=function(frame){var encoder,page,stream,transfer;encoder=new GIFEncoder(frame.width,frame.height);if(frame.index===0){encoder.writeHeader()}else{encoder.firstFrame=false}encoder.setTransparent(frame.transparent);encoder.setRepeat(frame.repeat);encoder.setDelay(frame.delay);encoder.setQuality(frame.quality);encoder.setDither(frame.dither);encoder.setGlobalPalette(frame.globalPalette);encoder.addFrame(frame.data);if(frame.last){encoder.finish()}if(frame.globalPalette===true){frame.globalPalette=encoder.getGlobalPalette()}stream=encoder.stream();frame.data=stream.pages;frame.cursor=stream.cursor;frame.pageSize=stream.constructor.pageSize;if(frame.canTransfer){transfer=function(){var i,len,ref,results;ref=frame.data;results=[];for(i=0,len=ref.length;i<len;i++){page=ref[i];results.push(page.buffer)}return results}();return self.postMessage(frame,transfer)}else{return self.postMessage(frame)}};self.onmessage=function(event){return renderFrame(event.data)}},{\"./GIFEncoder.js\":1}]},{},[4]);\n//# sourceMappingURL=gif.worker.js.map\n";
let gifWorkerUrl = null;

function waitForVideoSeek(video, time) {
  return new Promise((resolve, reject) => {
    const onSeeked = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('The video could not seek to the requested frame.')); };
    const cleanup = () => { video.removeEventListener('seeked', onSeeked); video.removeEventListener('error', onError); };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = time;
    if (Math.abs(video.currentTime - time) < 0.001 && !video.seeking) { cleanup(); resolve(); }
  });
}

function localGifFilename() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `clipscope-gif-${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.gif`;
}

async function makeGifFromRange() {
  const start = state.capturedStart, end = state.capturedEnd;
  if (!state.editedVideoFile || !els.videoPlayer.src) {
    alert('Load the edited video before making a GIF.');
    return;
  }
  if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) {
    alert('Set both the start and end times on the edited video first.');
    return;
  }
  if (end <= start) {
    alert('The GIF end time must be later than its start time.');
    return;
  }
  const duration = end - start;
  if (duration > 10) {
    alert('This range is longer than 10 seconds. Shorten the captured range to 10 seconds or less, then try again.');
    return;
  }
  if (!window.GIF) {
    alert('The local GIF encoder did not load. Check that vendor/gif.js is present beside index.html.');
    return;
  }
  const video = els.videoPlayer;
  if (video.readyState < 2) {
    alert('Wait for the edited video to finish loading, then try again.');
    return;
  }

  const width = Number(els.gifWidth.value) || 480;
  const fps = Number(els.gifFps.value) || 10;
  const height = Math.max(1, Math.round(width * (video.videoHeight / video.videoWidth)));
  const totalFrames = Math.max(1, Math.ceil(duration * fps));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const priorTime = video.currentTime;
  const wasPlaying = !video.paused;
  const priorProgress = els.gifProgress.value;

  els.makeGif.disabled = true;
  els.gifProgress.hidden = false;
  els.gifProgress.max = totalFrames;
  els.gifProgress.value = 0;
  els.gifStatus.textContent = 'Preparing GIF…';
  try {
    video.pause();
    const frames = [];
    for (let i = 0; i < totalFrames; i++) {
      const time = Math.min(end, start + i / fps);
      await waitForVideoSeek(video, time);
      context.drawImage(video, 0, 0, width, height);
      frames.push(context.getImageData(0, 0, width, height));
      els.gifProgress.value = i + 1;
      els.gifStatus.textContent = `Capturing frame ${i + 1} of ${totalFrames}…`;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }

    if (!gifWorkerUrl) {
      gifWorkerUrl = URL.createObjectURL(new Blob([GIF_WORKER_SOURCE], { type: 'application/javascript' }));
    }
    const gif = new GIF({
      workers: 2,
      workerScript: gifWorkerUrl,
      width,
      height,
      quality: 10,
      repeat: 0
    });
    frames.forEach(frame => gif.addFrame(frame, { delay: Math.round(1000 / fps), copy: true }));
    gif.on('progress', progress => {
      els.gifStatus.textContent = `Encoding GIF… ${Math.round(progress * 100)}%`;
    });
    const blob = await new Promise((resolve, reject) => {
      gif.on('finished', resolve);
      gif.on('error', reject);
      try { gif.render(); } catch (error) { reject(error); }
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = localGifFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    els.gifStatus.textContent = `GIF ready — ${(blob.size / 1024 / 1024).toFixed(2)} MB downloaded.`;
  } catch (error) {
    console.error('ClipScope GIF export failed:', error);
    els.gifStatus.textContent = 'GIF export failed.';
    alert(`Could not create the GIF: ${error.message || error}`);
  } finally {
    try { await waitForVideoSeek(video, Math.min(priorTime, video.duration || priorTime)); } catch {}
    if (wasPlaying) video.play().catch(() => {});
    els.makeGif.disabled = false;
  }
}

$('makeGif').addEventListener('click', makeGifFromRange);

$('addCriterion').addEventListener('click', () => { state.rubric.push({name:'',weight:0,score:0,evidence:'',notes:''}); renderRubric(); updateAll(false); });
$('saveProject').addEventListener('click', saveLocal);
$('exportJson').addEventListener('click', exportJson);
$('previewReport').addEventListener('click', showReportPreview);
$('saveReport').addEventListener('click', saveReportToHistory);
$('printReport').addEventListener('click', printReport);
$('printPreview').addEventListener('click', printReport);
$('closePreview').addEventListener('click', hideReportPreview);
$('resetProject').addEventListener('click', () => {
  if (!confirm('Reset all project fields?')) return;
  localStorage.removeItem('clipscope-project'); location.reload();
});
