import { compareInvoice, compareCustom, reportText, INPUT_LIMIT } from './compare.mjs';
import { ANSWER } from './fixture.mjs';

// Measurement failure never prevents local verification from working.
const usagePractice = import('./usage.mjs').then(m => m.createUsageTracker({ tool: 'extraction-checkup' })).catch(() => null);
const usageByo = import('./usage.mjs').then(m => m.createUsageTracker({ tool: 'extraction-checkup-byo' })).catch(() => null);
const trackPractice = (name, sample = false) => { usagePractice.then(t => t?.event(name, { sample })).catch(() => {}); };
const trackByo = (name, sample = false) => { usageByo.then(t => t?.event(name, { sample })).catch(() => {}); };

const byId = id => document.getElementById(id);
if (new URLSearchParams(location.search).get('qa') === '1') byId('qa-notice')?.removeAttribute('hidden');

const tabByo = byId('tab-byo');
const tabPractice = byId('tab-practice');
const panelByo = byId('panel-byo');
const panelPractice = byId('panel-practice');
const practiceInputWrap = byId('practice-input-wrap');

const input = byId('response');
const byoExpected = byId('byo-expected');
const byoActual = byId('byo-actual');
const byoArrayKey = byId('byo-array-key');
const reportArea = byId('report');
const controls = byId('report-controls');

let activeMode = 'byo';
let sampleMode = false;
let sampleName = '';
let loadedExampleText = '';
let byoSampleMode = false;
let byoLoadedExpected = '';
let byoLoadedActual = '';
let output = '';
let lastFixtureExport = null;
let reportSample = false;
let reportMode = 'byo';
let sampleRequest = 0;

function announce(message, target = 'status') { byId(target).textContent = message; }
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setMode(mode) {
  activeMode = mode === 'practice' ? 'practice' : 'byo';
  const isByo = activeMode === 'byo';
  tabByo.setAttribute('aria-selected', String(isByo));
  tabPractice.setAttribute('aria-selected', String(!isByo));
  tabByo.className = isByo ? 'mode-tab active' : 'mode-tab secondary';
  tabPractice.className = !isByo ? 'mode-tab active' : 'mode-tab secondary';
  panelByo.hidden = !isByo;
  panelPractice.hidden = isByo;
  practiceInputWrap.hidden = isByo;
  clearReport(isByo
    ? 'Paste Expected + Model JSON and click Compare JSON — or load the 1-click swapped-SKU example.'
    : 'Paste your Invoice 000147 response and choose Compare response, or load a synthetic example.');
  announce('');
}

tabByo.addEventListener('click', () => setMode('byo'));
tabPractice.addEventListener('click', () => setMode('practice'));
if (location.hash === '#practice' || location.hash === '#check-title') setMode('practice');

function clearReport(message = 'Paste JSON and compare to inspect all four validation layers.') {
  reportArea.replaceChildren(element('p', message, 'empty-message'));
  reportArea.dataset.state = 'empty';
  controls.hidden = true;
  byId('plain-report').value = '';
  input.removeAttribute('aria-invalid');
  byoExpected.removeAttribute('aria-invalid');
  byoActual.removeAttribute('aria-invalid');
  output = '';
  lastFixtureExport = null;
}

function editedExampleLabel() {
  if (activeMode === 'byo') {
    return byoSampleMode && (byoExpected.value !== byoLoadedExpected || byoActual.value !== byoLoadedActual)
      ? 'Example pair edited. Treated as synthetic demo until reset.'
      : '';
  }
  return sampleMode && input.value !== loadedExampleText
    ? `Input changed after loading ${sampleName}. Its origin is unverified.`
    : '';
}

function updateInputState() {
  byId('character-count').textContent = `${input.value.length.toLocaleString('en-US')} / ${INPUT_LIMIT.toLocaleString('en-US')} characters`;
  const source = byId('input-source');
  source.dataset.sample = String(sampleMode);
  source.textContent = sampleMode
    ? `${editedExampleLabel() || `Synthetic example: ${sampleName}.`} Reset before pasting your own response. Example checks do not count as reader use.`
    : 'Your response is not saved here. Reset clears the exercise.';
  const byoSrc = byId('byo-source');
  byoSrc.dataset.sample = String(byoSampleMode);
  byoSrc.textContent = byoSampleMode
    ? `${editedExampleLabel() || 'Loaded synthetic swapped-SKU example pair.'} Click Reset before pasting your own JSON. Example checks are excluded from reader counts.`
    : 'Your JSON never leaves this browser tab. Reset clears both inputs.';
}

const groupLabels = {
  value: 'Value differences', missing: 'Missing or uncertain',
  format: 'Format & type issues', structure: 'Row or schema structure',
  extra: 'Extra fields or rows', input: 'Input problem'
};

function renderLayers(layers) {
  if (!layers?.length) return null;
  const grid = element('div', undefined, 'layer-grid');
  for (const layer of layers) {
    const card = element('div', undefined, `layer-card ${layer.status}`);
    const top = element('div', undefined, 'layer-top');
    top.append(element('span', layer.name, 'layer-name'));
    const badge = layer.status === 'pass' ? 'PASS' : layer.status === 'fail' ? 'FAIL' : 'N/A';
    top.append(element('span', badge, `layer-badge ${layer.status}`));
    card.append(top, element('p', layer.detail, 'layer-detail'));
    grid.append(card);
  }
  return grid;
}

function showReport(report, isSample, mode) {
  reportArea.replaceChildren();
  reportArea.dataset.state = report.status;
  const summary = element('div', undefined, `report-summary ${report.status}`);
  const title = report.status === 'match'
    ? (mode === 'byo' ? `All ${report.expected_fields} expected fields match.` : 'All 37 fields match this exercise.')
    : report.status === 'invalid' ? 'The JSON could not be compared.'
    : `${report.matched_fields} of ${report.expected_fields} fields match.`;
  summary.append(element('strong', title));
  summary.append(element('p', report.status === 'invalid'
    ? 'No field values were judged. Fix the input problem below and compare again.'
    : report.status === 'match'
      ? 'Zero value, format, missing-field, or extra-field findings.'
      : `${report.findings.length} finding${report.findings.length === 1 ? '' : 's'} to review. Format/type findings remain separate from wrong-value verdicts.`));
  const editedLabel = editedExampleLabel();
  if (isSample) {
    summary.append(element('p', editedLabel || `Built-in synthetic example${sampleName ? `: ${sampleName}` : ''}. Not an observed AI result.`, 'sample-label'));
  }
  reportArea.append(summary);

  const layersEl = renderLayers(report.layers);
  if (layersEl) reportArea.append(layersEl);

  for (const [kind, label] of Object.entries(groupLabels)) {
    const findings = report.findings.filter(finding => finding.kind === kind);
    if (!findings.length) continue;
    const group = element('section', undefined, 'finding-group');
    group.append(element('h4', `${label} (${findings.length})`));
    for (const finding of findings) {
      const row = element('div', undefined, 'finding');
      row.append(element('code', finding.path), element('p', finding.message));
      if (kind !== 'input') {
        const values = element('dl');
        for (const key of ['expected', 'received']) {
          const value = element('dd');
          value.append(element('pre', finding[key]));
          values.append(element('dt', key === 'expected' ? 'Expected' : 'Received'), value);
        }
        row.append(values);
      }
      group.append(row);
    }
    reportArea.append(group);
  }
  const sampleReportLabel = editedLabel || `Input: built-in synthetic example${sampleName ? ` (${sampleName})` : ''}; not an observed AI output.`;
  output = (isSample ? `${sampleReportLabel}\n\n` : '') + reportText(report);
  reportSample = isSample;
  reportMode = mode;
  byId('plain-report').value = output;
  controls.hidden = false;
  byId('report-title').focus();
  announce(report.status === 'invalid' ? 'JSON could not be compared. Review the input problem.' : title);
}

// --- BYO JSON Mode ---
byId('byo-compare').addEventListener('click', () => {
  if (!byoExpected.value.trim() || !byoActual.value.trim()) {
    clearReport('Paste both Expected JSON and Model output JSON first — or click Load swapped-SKU example.');
    if (!byoExpected.value.trim()) { byoExpected.setAttribute('aria-invalid', 'true'); byoExpected.focus(); }
    else { byoActual.setAttribute('aria-invalid', 'true'); byoActual.focus(); }
    announce('Paste both Expected JSON and Model output JSON before comparing.');
    return;
  }
  trackByo('start', byoSampleMode);
  const report = compareCustom(byoExpected.value, byoActual.value, { arrayKey: byoArrayKey.value });
  showReport(report, byoSampleMode, 'byo');
  byoExpected.setAttribute('aria-invalid', String(report.status === 'invalid' && report.findings[0]?.path?.includes('expected')));
  byoActual.setAttribute('aria-invalid', String(report.status === 'invalid' && report.findings[0]?.path?.includes('model')));
  if (report.status === 'match' || report.status === 'differences') {
    trackByo('complete', byoSampleMode);
    try {
      lastFixtureExport = {
        schema: 'aitoolcast-regression-fixture-v1',
        created_at: new Date().toISOString(),
        array_key: byoArrayKey.value,
        expected: JSON.parse(byoExpected.value),
        actual: JSON.parse(byoActual.value),
        report,
      };
    } catch { lastFixtureExport = null; }
  }
});

for (const box of [byoExpected, byoActual]) {
  box.addEventListener('input', () => {
    updateInputState();
    if (output || box.hasAttribute('aria-invalid')) clearReport('Input changed. Click Compare JSON to regenerate the report.');
  });
}

byId('byo-reset').addEventListener('click', () => {
  byoExpected.value = '';
  byoActual.value = '';
  byoSampleMode = false;
  byoLoadedExpected = '';
  byoLoadedActual = '';
  byId('plain-report-detail').open = false;
  updateInputState();
  clearReport('Cleared. Paste your own Expected JSON and Model output JSON.');
  announce('Reset complete. Paste your own JSON.');
  byoExpected.focus();
});

byId('byo-load-example').addEventListener('click', async () => {
  if ((byoExpected.value.trim() || byoActual.value.trim()) && !await confirmSampleReplace()) return;
  const swapped = structuredClone(ANSWER);
  swapped.line_items[0].item_id = '0012';
  swapped.line_items[1].item_id = '0008';
  byoExpected.value = JSON.stringify(ANSWER, null, 2);
  byoActual.value = JSON.stringify(swapped, null, 2);
  byoLoadedExpected = byoExpected.value;
  byoLoadedActual = byoActual.value;
  byoSampleMode = true;
  sampleName = 'Swapped equal-price item IDs (0008 <-> 0012)';
  updateInputState();
  const report = compareCustom(byoExpected.value, byoActual.value, { arrayKey: byoArrayKey.value });
  showReport(report, true, 'byo');
  lastFixtureExport = {
    schema: 'aitoolcast-regression-fixture-v1',
    created_at: new Date().toISOString(),
    synthetic_example: true,
    array_key: byoArrayKey.value,
    expected: ANSWER,
    actual: swapped,
    report,
  };
});

// --- Practice Invoice 000147 Mode ---
byId('compare').addEventListener('click', () => {
  if (!input.value.trim()) {
    clearReport('Paste a JSON response first, or load a clearly labeled synthetic example below the input.');
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    announce('Paste a JSON response before comparing.');
    return;
  }
  trackPractice('start', sampleMode);
  const report = compareInvoice(input.value);
  showReport(report, sampleMode, 'practice');
  input.setAttribute('aria-invalid', String(report.status === 'invalid'));
  if (report.status === 'match' || report.status === 'differences') {
    trackPractice('complete', sampleMode);
    try {
      lastFixtureExport = {
        schema: 'aitoolcast-regression-fixture-v1',
        created_at: new Date().toISOString(),
        fixture: 'synthetic-invoice-000147',
        expected: ANSWER,
        actual: JSON.parse(input.value),
        report,
      };
    } catch { lastFixtureExport = null; }
  }
});

input.addEventListener('input', () => {
  sampleRequest += 1;
  updateInputState();
  if (output || input.hasAttribute('aria-invalid')) clearReport('Your response changed. Compare again to generate a current report.');
  announce('');
});

byId('reset').addEventListener('click', () => {
  sampleRequest += 1;
  input.value = '';
  sampleMode = false;
  sampleName = '';
  loadedExampleText = '';
  byId('plain-report-detail').open = false;
  updateInputState();
  clearReport();
  announce('Exercise reset. Paste your own response when ready.');
  input.focus();
});

function confirmSampleReplace() {
  const dialog = byId('replace-response-dialog');
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'replace'), { once: true });
    dialog.showModal();
  });
}

byId('load-sample').addEventListener('click', async () => {
  if (input.value.trim() && !await confirmSampleReplace()) return;
  const request = ++sampleRequest;
  const button = byId('load-sample');
  const selected = byId('sample');
  const name = selected.options[selected.selectedIndex].text;
  const file = selected.value;
  button.disabled = true;
  button.textContent = 'Loading…';
  try {
    const response = await fetch(`./fixture/samples/${file}.json`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Sample unavailable');
    const text = await response.text();
    if (request !== sampleRequest) return;
    input.value = text;
    loadedExampleText = input.value;
    sampleMode = true;
    sampleName = name;
    clearReport('Synthetic example loaded. Choose Compare response to inspect the prepared control.');
    updateInputState();
    input.focus();
    announce(`Loaded synthetic example: ${name}. Choose Compare response.`);
  } catch {
    if (request === sampleRequest) announce('The example could not be loaded. Try again, or paste your own JSON response.');
  } finally {
    button.disabled = false;
    button.textContent = 'Load example';
  }
});

async function copy(text, success, fallback, target = 'status') {
  try {
    await navigator.clipboard.writeText(text);
    announce(success, target);
    return true;
  } catch {
    announce(fallback, target);
    return false;
  }
}

byId('copy-prompt').addEventListener('click', async () => {
  const copied = await copy(byId('extraction-prompt').textContent, 'Extraction instruction copied.', 'Clipboard unavailable. Open the full instruction and select its text to copy.', 'preparation-status');
  if (!copied) byId('extraction-prompt').parentElement.open = true;
});

byId('copy-schema').addEventListener('click', async () => {
  const button = byId('copy-schema');
  button.disabled = true;
  try {
    const response = await fetch('./response-schema.json');
    if (!response.ok) throw new Error('Schema unavailable');
    await copy(await response.text(), 'JSON schema copied.', 'Clipboard unavailable. Use Download schema or open the schema link in the rules.', 'preparation-status');
  } catch { announce('The schema could not be loaded. Use the schema link in the comparison rules.', 'preparation-status'); }
  finally { button.disabled = false; }
});

byId('copy-report').addEventListener('click', async () => {
  if (!output) return;
  const copied = await copy(output, 'Report copied.', 'Clipboard unavailable. Select the plain-text report below or download it.');
  if (copied) {
    if (reportMode === 'byo') trackByo('copy', reportSample);
    else trackPractice('copy', reportSample);
  } else {
    byId('plain-report-detail').open = true;
    byId('plain-report').focus();
    byId('plain-report').select();
  }
});

function triggerDownload(content, filename, mime) {
  let url;
  try {
    url = URL.createObjectURL(new Blob([content], { type: mime }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch { return false; }
  finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

byId('download-report').addEventListener('click', () => {
  if (!output) return;
  if (triggerDownload(output, 'ai-extraction-checkup-report.txt', 'text/plain;charset=utf-8')) {
    if (reportMode === 'byo') trackByo('export', reportSample);
    else trackPractice('export', reportSample);
    announce('Report download started. Check your browser’s downloads.');
  } else {
    announce('The download could not be started. Copy the report or select its plain text instead.');
  }
});

byId('download-fixture').addEventListener('click', () => {
  if (!lastFixtureExport) {
    announce('Compare valid JSON first to export a regression fixture.');
    return;
  }
  if (triggerDownload(JSON.stringify(lastFixtureExport, null, 2) + '\n', 'aitoolcast-regression-fixture.json', 'application/json;charset=utf-8')) {
    if (reportMode === 'byo') trackByo('export', reportSample);
    else trackPractice('export', reportSample);
    announce('Regression fixture JSON download started.');
  } else {
    announce('Fixture download failed.');
  }
});

byId('download-practice').addEventListener('click', () => trackPractice('practice_download'));
updateInputState();
