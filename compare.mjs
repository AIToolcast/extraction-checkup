import { ANSWER } from './fixture.mjs';

export const FIXTURE_ID = 'synthetic-invoice-000147';
export const RULE_VERSION = '1.0.0';
export const CUSTOM_RULE_VERSION = '2.0.0';
export const INPUT_LIMIT = 65536;
const AUTO_ARRAY_KEYS = ['line_id', 'id', 'item_id', 'sku', 'code', 'key', 'name'];

const money = new Set(['unit_price', 'line_total', 'subtotal', 'discount_amount',
  'taxable_amount', 'tax_amount', 'shipping', 'total']);
const decimal = new Set([...money, 'quantity', 'discount_rate', 'tax_rate']);
const descriptive = new Set(['seller', 'buyer', 'description']);
const rootFields = Object.keys(ANSWER).filter(key => key !== 'line_items');
const rowFields = Object.keys(ANSWER.line_items[0]);
const expectedFields = rootFields.length + ANSWER.line_items.length * rowFields.length;
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const show = value => value === undefined ? '(not provided)'
  : typeof value === 'number' && !Number.isFinite(value) ? '(non-finite JSON number)'
  : JSON.stringify(value);
const label = key => key.replaceAll('_', ' ').replace(/\bid\b/g, 'ID');

class InputError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function parseJsonText(text, labelPrefix = '', requireObject = true) {
  const prefix = labelPrefix ? `${labelPrefix}: ` : '';
  if (typeof text !== 'string') throw new InputError('text_required', `${prefix}Paste JSON text.`);
  if (text.length > INPUT_LIMIT) {
    throw new InputError('input_limit', `${prefix}Keep the response within ${INPUT_LIMIT} characters.`);
  }
  let value;
  try { value = JSON.parse(text); }
  catch { throw new InputError('invalid_json', `${prefix}Use valid JSON without code fences, comments or trailing commas.`); }

  // JSON.parse validates grammar, but discards duplicate members. Scan the valid
  // source before comparison so literal and escaped duplicate keys stay visible.
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]:,]|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  const stack = [];
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    const top = stack.at(-1);
    if (token === '{' || token === '[') {
      stack.push({ type: token, keys: new Set(), wantsKey: token === '{' });
      if (stack.length > 16) throw new InputError('depth_limit', `${prefix}This checker does not accept nesting deeper than 16 levels.`);
    } else if (token === '}' || token === ']') {
      stack.pop();
    } else if (token === ',' && top?.type === '{') {
      top.wantsKey = true;
    } else if (top?.type === '{' && top.wantsKey && token.startsWith('"')) {
      const key = JSON.parse(token);
      if (top.keys.has(key)) {
        throw new InputError('duplicate_key', `${prefix}Key ${show(key)} occurs twice in one object (character ${match.index + 1}). Remove the ambiguity; no values were compared.`);
      }
      top.keys.add(key);
      top.wantsKey = false;
    }
  }
  if (requireObject && !object(value)) throw new InputError('root_object', `${prefix}The response must be one JSON object.`);
  return value;
}

function parseResponse(text) {
  return parseJsonText(text, '', true);
}

// Exact decimal equality through strings; no binary floating-point conversion,
// tolerances, percentage conversion, exponent expansion or currency guessing.
function normalizeDecimal(text) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const whole = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] || '').replace(/0+$/, '');
  const nonzero = whole !== '0' || fraction !== '';
  return (match[1] === '-' && nonzero ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(text + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

export function compareInvoice(text) {
  const report = { fixture: FIXTURE_ID, rules: RULE_VERSION, status: 'differences',
    expected_fields: expectedFields, matched_fields: 0, findings: [] };
  const add = (kind, code, path, expected, received, message) => {
    report.findings.push({ kind, code, path, expected: show(expected), received: show(received), message });
  };
  let candidate;
  try { candidate = parseResponse(text); }
  catch (error) {
    if (!(error instanceof InputError)) throw error;
    report.status = 'invalid';
    report.matched_fields = null;
    add('input', error.code, '$', undefined, undefined, error.message);
    return report;
  }

  function fields(actual, expected, keys, path, context) {
    for (const key of Object.keys(actual)) {
      if (!keys.includes(key)) add('extra', 'extra_field', `${path}[${show(key)}]`,
        undefined, actual[key], `${context}: ${show(key)} is not part of this exercise's schema.`);
    }
    for (const key of keys) {
      const location = `${path}.${key}`;
      const want = expected[key];
      const got = has(actual, key) ? actual[key] : undefined;
      const name = `${context}: ${label(key)}`;
      if (got === undefined || got === null || (typeof got === 'string' && !got.trim())) {
        add('missing', got === null ? 'uncertain_value' : 'missing_value', location, want, got,
          `${name} is missing or uncertain. Do not invent a value; check the practice invoice.`);
        continue;
      }
      if (typeof got !== 'string') {
        add('format', 'string_required', location, want, got,
          `${name} must be a JSON string. No value verdict is assigned to this type mismatch.`);
        continue;
      }
      const trimmed = got.trim();
      let normalized = trimmed;
      let normalizedWant = want;
      let formatOkay = true;
      if (decimal.has(key)) {
        normalized = normalizeDecimal(trimmed);
        normalizedWant = normalizeDecimal(want);
        if (normalized === null) {
          add('format', 'decimal_format', location, want, got,
            `${name} needs plain decimal text, without currency signs, commas, units, percent signs or exponents.`);
          continue;
        }
        if (key === 'discount_amount' && normalized === '-' + normalizedWant) {
          add('format', 'discount_convention', location, want, got,
            'Discount amount is the positive magnitude to subtract. The invoice prints a minus sign; the exercise instruction asks for "14.40". This is a representation-rule difference, not a general model-quality finding.');
          continue;
        }
        const pattern = money.has(key) ? /^-?(?:0|[1-9]\d*)\.\d{2}$/ : /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
        if (!pattern.test(trimmed)) {
          formatOkay = false;
          add('format', 'decimal_representation', location, want, got,
            `${name}: ${money.has(key) ? 'use two decimal places for money' : 'use an unsigned plain decimal fraction or quantity'}, without extra leading zeroes or a plus sign.`);
        }
      } else if (key === 'invoice_date' && !validDate(trimmed)) {
        add('format', 'date_format', location, want, got, `${name} needs a valid YYYY-MM-DD date; dates are not guessed or reformatted.`);
        continue;
      } else if (descriptive.has(key)) {
        normalized = trimmed.replace(/\s+/gu, ' ');
        normalizedWant = want.replace(/\s+/gu, ' ');
      }
      if (normalized !== normalizedWant) {
        add('value', 'value_mismatch', location, want, got,
          `${name}: expected ${show(want)}; received ${show(got)}.`);
      } else if (formatOkay) {
        report.matched_fields += 1;
      }
    }
  }

  // line_items is checked separately; do not count it as a scalar field.
  const header = Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== 'line_items'));
  fields(header, ANSWER, rootFields, '$', 'Invoice');
  const rows = candidate.line_items;
  if (!has(candidate, 'line_items')) {
    add('missing', 'missing_rows', '$.line_items', 'Four rows, identified 01 through 04', undefined,
      'The line_items array is missing.');
  } else if (!Array.isArray(rows)) {
    add('structure', 'rows_array', '$.line_items', 'An array of row objects', rows,
      'line_items must be an array; rows are not inferred from another shape.');
  } else if (rows.length > 20) {
    add('structure', 'row_limit', '$.line_items', 'At most 20 submitted rows for this four-row exercise', rows.length,
      'Too many rows for this fixed exercise. No row values were compared.');
  } else {
    const byId = new Map();
    const duplicateIds = new Set();
    for (const [index, row] of rows.entries()) {
      const path = `$.line_items[${index}]`;
      if (!object(row)) {
        add('structure', 'row_object', path, 'A row object', row, `Submitted row ${index + 1} must be an object.`);
        continue;
      }
      if (!has(row, 'line_id') || typeof row.line_id !== 'string' || !row.line_id.trim()) {
        add('structure', 'row_id_required', path + '.line_id', 'A printed line ID string', row.line_id,
          `Submitted row ${index + 1} has no usable line ID. No row alignment was guessed.`);
        continue;
      }
      const id = row.line_id.trim();
      if (byId.has(id)) {
        if (!duplicateIds.has(id)) add('structure', 'duplicate_row', path + '.line_id',
          'A unique printed line ID', id, `Line ID ${show(id)} appears more than once. None of its conflicting rows were compared.`);
        duplicateIds.add(id);
      } else byId.set(id, row);
    }
    const knownIds = new Set(ANSWER.line_items.map(row => row.line_id));
    for (const id of byId.keys()) {
      if (!knownIds.has(id)) add('extra', 'extra_row', `$.line_items[line_id=${show(id)}]`,
        'Only the printed line IDs 01, 02, 03 and 04', id, `No practice-invoice row has line ID ${show(id)}. Leading zeroes matter.`);
    }
    for (const expected of ANSWER.line_items) {
      const id = expected.line_id;
      const path = `$.line_items[line_id=${show(id)}]`;
      if (duplicateIds.has(id)) continue;
      if (!byId.has(id)) {
        add('missing', 'missing_row', path, expected, undefined, `Row ${id} (${expected.description}) is missing.`);
      } else fields(byId.get(id), expected, rowFields, path, `Row ${id}`);
    }
  }
  if (report.findings.length === 0) report.status = 'match';
  report.layers = invoiceLayers(candidate, report);
  return report;
}

function parseMoneyCents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(s)) return null;
  const num = Number(s);
  return Number.isFinite(num) ? Math.round(num * 100) : null;
}

function checkArithmeticLayers(candidate) {
  if (!object(candidate) || !Array.isArray(candidate.line_items) || !candidate.line_items.length) {
    return { applicable: false, status: 'na', detail: 'No invoice line_items array with totals detected' };
  }
  let lineSum = 0;
  for (const row of candidate.line_items) {
    if (!object(row)) return { applicable: true, status: 'fail', detail: 'Line item is not an object' };
    const qty = Number(String(row.quantity ?? '').trim());
    const unit = Number(String(row.unit_price ?? '').trim());
    const lt = parseMoneyCents(row.line_total);
    if (!Number.isFinite(qty) || !Number.isFinite(unit) || lt === null) {
      return { applicable: true, status: 'fail', detail: 'Missing or non-numeric line quantity/price/total' };
    }
    if (Math.abs(Math.round(qty * unit * 100) - lt) > 1) {
      return { applicable: true, status: 'fail', detail: `Row ${row.line_id || '?'} qty × unit_price disagrees with line_total` };
    }
    lineSum += lt;
  }
  const sub = parseMoneyCents(candidate.subtotal);
  const disc = parseMoneyCents(candidate.discount_amount ?? '0') ?? 0;
  const tax = parseMoneyCents(candidate.tax_amount ?? '0') ?? 0;
  const ship = parseMoneyCents(candidate.shipping ?? '0') ?? 0;
  const tot = parseMoneyCents(candidate.total);
  if (sub === null || tot === null) {
    return { applicable: true, status: 'fail', detail: 'Missing or non-numeric subtotal/total' };
  }
  if (Math.abs(lineSum - sub) > 1) {
    return { applicable: true, status: 'fail', detail: `Line sum (${(lineSum / 100).toFixed(2)}) ≠ subtotal (${(sub / 100).toFixed(2)})` };
  }
  const expectedTot = sub - Math.abs(disc) + tax + ship;
  if (Math.abs(expectedTot - tot) > 1) {
    return { applicable: true, status: 'fail', detail: `Header math (${(expectedTot / 100).toFixed(2)}) ≠ total (${(tot / 100).toFixed(2)})` };
  }
  return { applicable: true, status: 'pass', detail: `Line items ($${(lineSum / 100).toFixed(2)}) and grand total ($${(tot / 100).toFixed(2)}) reconcile` };
}

function invoiceLayers(candidate, report) {
  const shapeFindings = report.findings.filter(f => ['structure', 'extra', 'format', 'missing'].includes(f.kind));
  const math = checkArithmeticLayers(candidate);
  return [
    { name: '1. JSON Syntax', status: 'pass', detail: 'Valid JSON with zero duplicate keys' },
    { name: '2. Shape & Types', status: shapeFindings.length === 0 ? 'pass' : 'fail',
      detail: shapeFindings.length === 0 ? 'All required keys, strings, and row shapes valid' : `${shapeFindings.length} schema/format/missing finding${shapeFindings.length === 1 ? '' : 's'}` },
    { name: '3. Line & Total Math', status: math.status, detail: math.detail },
    { name: '4. Source Match', status: report.status === 'match' ? 'pass' : 'fail',
      detail: report.status === 'match' ? `All ${report.expected_fields}/${report.expected_fields} fields match source` : `${report.matched_fields}/${report.expected_fields} fields match (${report.findings.length} finding${report.findings.length === 1 ? '' : 's'})` },
  ];
}

function pickArrayKey(expectedArr, requestedKey) {
  if (!expectedArr.length || !expectedArr.every(object)) return null;
  if (requestedKey === 'index') return null;
  const candidates = requestedKey && requestedKey !== 'auto' ? [requestedKey] : AUTO_ARRAY_KEYS;
  for (const key of candidates) {
    const vals = expectedArr.map(r => (has(r, key) && (typeof r[key] === 'string' || typeof r[key] === 'number')) ? String(r[key]).trim() : '');
    if (vals.every(Boolean) && new Set(vals).size === vals.length) return key;
  }
  return null;
}

export function compareCustom(expectedText, actualText, options = {}) {
  const arrayKey = options.arrayKey || 'auto';
  const trimStrings = options.trimStrings !== false;
  const report = {
    mode: 'custom',
    fixture: 'custom-byo-json',
    rules: CUSTOM_RULE_VERSION,
    status: 'differences',
    expected_fields: 0,
    matched_fields: 0,
    findings: [],
    layers: [],
  };
  const add = (kind, code, path, expected, received, message) => {
    report.findings.push({ kind, code, path, expected: show(expected), received: show(received), message });
  };

  let expected, actual;
  try {
    expected = parseJsonText(expectedText, 'Expected JSON', false);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    report.status = 'invalid';
    report.matched_fields = null;
    add('input', error.code, '$ (expected)', undefined, undefined, error.message);
    report.layers = [
      { name: '1. JSON Syntax', status: 'fail', detail: error.message },
      { name: '2. Shape & Types', status: 'na', detail: 'Skipped until JSON parses cleanly' },
      { name: '3. Line & Total Math', status: 'na', detail: 'Skipped' },
      { name: '4. Source Match', status: 'fail', detail: 'No fields compared' },
    ];
    return report;
  }
  try {
    actual = parseJsonText(actualText, 'Model output JSON', false);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    report.status = 'invalid';
    report.matched_fields = null;
    add('input', error.code, '$ (model output)', undefined, undefined, error.message);
    report.layers = [
      { name: '1. JSON Syntax', status: 'fail', detail: error.message },
      { name: '2. Shape & Types', status: 'na', detail: 'Skipped until JSON parses cleanly' },
      { name: '3. Line & Total Math', status: 'na', detail: 'Skipped' },
      { name: '4. Source Match', status: 'fail', detail: 'No fields compared' },
    ];
    return report;
  }

  function walk(want, got, path) {
    if (object(want)) {
      if (!object(got)) {
        report.expected_fields += 1;
        add('structure', 'object_required', path, want, got, `${path}: expected a JSON object.`);
        return;
      }
      for (const k of Object.keys(got)) {
        if (!has(want, k)) {
          add('extra', 'extra_field', `${path}.${k}`, undefined, got[k], `${path}: unexpected extra field ${show(k)}.`);
        }
      }
      for (const k of Object.keys(want)) {
        const nextPath = `${path}.${k}`;
        if (!has(got, k)) {
          countLeaves(want[k]);
          add('missing', 'missing_value', nextPath, want[k], undefined, `${nextPath}: required field is missing.`);
        } else {
          walk(want[k], got[k], nextPath);
        }
      }
      return;
    }

    if (Array.isArray(want)) {
      if (!Array.isArray(got)) {
        countLeaves(want);
        add('structure', 'array_required', path, want, got, `${path}: expected a JSON array.`);
        return;
      }
      const idKey = pickArrayKey(want, arrayKey);
      if (idKey) {
        const actualById = new Map();
        const dupIds = new Set();
        for (const [idx, row] of got.entries()) {
          const rPath = `${path}[${idx}]`;
          if (!object(row)) {
            add('structure', 'row_object', rPath, 'An object row', row, `${rPath}: expected an object row.`);
            continue;
          }
          const rawId = has(row, idKey) ? row[idKey] : undefined;
          if (rawId === undefined || rawId === null || (typeof rawId === 'string' && !rawId.trim())) {
            add('structure', 'row_id_required', `${rPath}.${idKey}`, `Unique ${idKey}`, rawId, `${rPath}: missing ${idKey}; row not aligned by position.`);
            continue;
          }
          const keyStr = String(rawId).trim();
          if (actualById.has(keyStr)) {
            if (!dupIds.has(keyStr)) {
              add('structure', 'duplicate_row', `${rPath}.${idKey}`, `Unique ${idKey}`, rawId, `${path}: duplicate ${idKey} ${show(keyStr)}; conflicting rows were not compared.`);
            }
            dupIds.add(keyStr);
          } else {
            actualById.set(keyStr, row);
          }
        }
        const wantIds = new Set(want.map(r => String(r[idKey]).trim()));
        for (const id of actualById.keys()) {
          if (!wantIds.has(id)) {
            add('extra', 'extra_row', `${path}[${idKey}=${show(id)}]`, undefined, actualById.get(id), `${path}: unexpected row with ${idKey}=${show(id)}.`);
          }
        }
        for (const row of want) {
          const id = String(row[idKey]).trim();
          const rPath = `${path}[${idKey}=${show(id)}]`;
          if (dupIds.has(id)) {
            countLeaves(row);
            continue;
          }
          if (!actualById.has(id)) {
            countLeaves(row);
            add('missing', 'missing_row', rPath, row, undefined, `${rPath}: expected row is missing.`);
          } else {
            walk(row, actualById.get(id), rPath);
          }
        }
      } else {
        const len = Math.max(want.length, got.length);
        for (let i = 0; i < len; i++) {
          const elPath = `${path}[${i}]`;
          if (i >= want.length) {
            add('extra', 'extra_element', elPath, undefined, got[i], `${elPath}: unexpected extra array item.`);
          } else if (i >= got.length) {
            countLeaves(want[i]);
            add('missing', 'missing_element', elPath, want[i], undefined, `${elPath}: expected array item is missing.`);
          } else {
            walk(want[i], got[i], elPath);
          }
        }
      }
      return;
    }

    // Scalar leaf comparison
    report.expected_fields += 1;
    if (got === null && want !== null) {
      add('missing', 'uncertain_value', path, want, got, `${path}: returned null instead of expected value.`);
      return;
    }
    if (typeof want !== typeof got) {
      const leadingZeroLoss = typeof want === 'string' && typeof got === 'number'
        && /^0\d+$/.test(want.trim()) && Number(want.trim()) === got;
      add('format', leadingZeroLoss ? 'leading_zero_loss' : 'type_mismatch', path, want, got,
        leadingZeroLoss
          ? `${path}: leading zeroes stripped — expected string ${show(want)}, received number ${show(got)}.`
          : `${path}: type mismatch — expected ${typeof want} (${show(want)}), received ${typeof got} (${show(got)}).`);
      return;
    }
    if (typeof want === 'string') {
      const w = trimStrings ? want.trim() : want;
      const g = trimStrings ? got.trim() : got;
      if (w === g) {
        report.matched_fields += 1;
      } else {
        add('value', 'value_mismatch', path, want, got, `${path}: expected ${show(want)}; received ${show(got)}.`);
      }
      return;
    }
    if (Object.is(want, got)) {
      report.matched_fields += 1;
    } else {
      add('value', 'value_mismatch', path, want, got, `${path}: expected ${show(want)}; received ${show(got)}.`);
    }
  }

  function countLeaves(node) {
    if (object(node)) {
      for (const k of Object.keys(node)) countLeaves(node[k]);
    } else if (Array.isArray(node)) {
      for (const item of node) countLeaves(item);
    } else {
      report.expected_fields += 1;
    }
  }

  walk(expected, actual, '$');
  if (report.findings.length === 0) report.status = 'match';

  const shapeFindings = report.findings.filter(f => ['structure', 'extra', 'format', 'missing'].includes(f.kind));
  const math = checkArithmeticLayers(actual);
  report.layers = [
    { name: '1. JSON Syntax', status: 'pass', detail: 'Both Expected & Model JSON valid (zero duplicate keys)' },
    { name: '2. Shape & Types', status: shapeFindings.length === 0 ? 'pass' : 'fail',
      detail: shapeFindings.length === 0 ? 'All keys, types, and row shapes match expected structure' : `${shapeFindings.length} type/structure/missing/extra finding${shapeFindings.length === 1 ? '' : 's'}` },
    { name: '3. Line & Total Math', status: math.status, detail: math.detail },
    { name: '4. Source Match', status: report.status === 'match' ? 'pass' : 'fail',
      detail: report.status === 'match' ? `All ${report.expected_fields}/${report.expected_fields} leaf fields match` : `${report.matched_fields}/${report.expected_fields} leaf fields match (${report.findings.length} finding${report.findings.length === 1 ? '' : 's'})` },
  ];
  return report;
}

export function reportText(report, generatedAt = new Date()) {
  const timestamp = generatedAt.toISOString();
  const isCustom = report.mode === 'custom';
  const lines = ['AI Extraction Checkup', `Fixture: ${report.fixture}`, `Rules: ${report.rules}`,
    `Report generated: ${timestamp}`, `Result: ${report.status}`,
    isCustom
      ? 'Scope: local comparison of user-supplied expected and model output JSON (zero uploads).'
      : 'Scope: one synthetic practice invoice; not a model benchmark or a check of arbitrary invoices.'];
  if (report.layers?.length) {
    lines.push('', 'Validation layers:');
    for (const layer of report.layers) {
      lines.push(`- ${layer.name}: ${layer.status.toUpperCase()} — ${layer.detail}`);
    }
  }
  if (report.status === 'match') {
    lines.push(isCustom
      ? `All ${report.expected_fields} expected leaf fields match with zero findings.`
      : 'All 37 expected scalar fields meet this exercise’s value and format rules.');
  }
  for (const finding of report.findings) {
    lines.push('', `[${finding.kind}] ${finding.path}`, finding.message,
      `Expected: ${finding.expected}`, `Received: ${finding.received}`);
  }
  return lines.join('\n') + '\n';
}
