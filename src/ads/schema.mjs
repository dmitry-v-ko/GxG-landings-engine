import { FORMATS } from './formats.mjs';

export const META_FIELDS = { primary_text:'Primary Text', headline:'Headline', description:'Description', cta_button:'CTA Button' };
export const STYLES = { header:'Header/Display', subheader:'Subheader', body:'Body', highlight:'Highlight/Offer', badge:'Badge/Label', cta_text:'CTA Text', caption:'Caption/Subtitles', disclaimer:'Disclaimer/Fine Print' };
export const CTA_BUTTONS = { LEARN_MORE:'Learn more', SHOP_NOW:'Shop now', SIGN_UP:'Sign up', CONTACT_US:'Contact us', BOOK_TRAVEL:'Book now', DOWNLOAD:'Download', APPLY_NOW:'Apply now', GET_QUOTE:'Get quote', SUBSCRIBE:'Subscribe' };
export const AD_FIELDS = ['enabled','code','name','template','formats','landing_code', ...Object.keys(META_FIELDS), ...Object.keys(STYLES), 'background_source','background_prompt','background_asset'];
export const isCreativeId = value => /^[a-z0-9-]{8,60}$/.test(value) && !/\d(-*\d){6}/.test(value);
export function rowFormats(row) { return row.formats ? row.formats.split('|') : Object.keys(FORMATS); }
export function validateRow(row, layout) {
  for (const key of Object.keys(row)) if (!AD_FIELDS.includes(key)) throw Error(`Unknown field: ${key}`);
  for (const field of AD_FIELDS) {
    if (typeof row[field] !== 'string' || row[field].length > 8000) throw Error(`${field}: expected text up to 8000 characters`);
    if (/\b[a-z][a-z\d+.-]*:\/\/|\b(?:data|javascript|file):/i.test(row[field])) throw Error(`${field}: URLs are not allowed; use a catalog id or store key`);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(row.code)) throw Error('code: expected slug up to 48 characters');
  if (!['true','false'].includes(row.enabled)) throw Error('enabled: expected true or false');
  if (!layout || row.template !== layout.id) throw Error('template: unknown template');
  const formats = rowFormats(row);
  if (new Set(formats).size !== formats.length || formats.some(f => !layout.formats.includes(f))) throw Error('formats: unsupported or duplicate format');
  if (formats.some(f => !isCreativeId(`${row.code}-${f}`))) throw Error('code: creative id must be 8–60 characters without phone-like digits');
  if (row.landing_code && !/^[a-z0-9][a-z0-9-]{0,47}$/.test(row.landing_code)) throw Error('landing_code: invalid code');
  for (const style of layout.styles.required) if (!row[style].trim()) throw Error(`${style}: required by template`);
  const declared = [...layout.styles.required, ...layout.styles.optional];
  for (const style of Object.keys(STYLES)) if (row[style] && !declared.includes(style)) throw Error(`${style}: not declared by template`);
  if (!Object.hasOwn(CTA_BUTTONS, row.cta_button)) throw Error('cta_button: invalid Meta CTA type');
  if (!['generated','clipart','reverse-landing'].includes(row.background_source)) throw Error('background_source: invalid source');
  if (row.background_source === 'generated' && !row.background_prompt.trim()) throw Error('background_prompt: required for generated background');
  if (row.background_source !== 'generated' && !row.background_asset) throw Error('background_asset: required');
  if (row.background_asset && !/^(?:[a-z0-9][a-z0-9-]*|backgrounds\/[a-f0-9]{64}\.(?:png|jpg|webp))$/.test(row.background_asset)) throw Error('background_asset: use a catalog id or content-addressed key');
  const warnings = [];
  for (const [field, limit] of [['primary_text',125],['headline',40],['description',30]]) if (row[field].length > limit) warnings.push(`${field}: above recommended ${limit} characters; verify placement preview`);
  if (row.highlight && !row.disclaimer) warnings.push('highlight: no disclaimer');
  if (/\d|[%₽$€]/.test(row.description) && !row.primary_text.includes(row.description)) warnings.push('description: check that important terms also appear in primary_text');
  if (row.cta_text.toLowerCase() === CTA_BUTTONS[row.cta_button].toLowerCase()) warnings.push('cta_text: duplicates CTA Button label');
  return warnings;
}

// Same dialect as engine.mjs; kept ads-local because landing code is outside this change's allowed paths.
export function parseCSV(input, fields = AD_FIELDS) {
  const text = String(input).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = []; let row = [], cell = '', quoted = false, closed = false;
  for (let i=0; i<text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i+1] === '"') { cell += '"'; i++; } else { quoted=false; closed=true; } }
      else cell += c;
      continue;
    }
    if (c === '"') { if (cell || closed) throw Error('CSV: unexpected quote'); quoted=true; }
    else if (c === ',' || c === '\n') { row.push(cell); cell=''; closed=false; if (c === '\n') { lines.push(row); row=[]; } }
    else { if (closed) throw Error('CSV: characters after closing quote'); cell += c; }
  }
  if (quoted) throw Error('CSV: unclosed quote');
  if (cell || row.length || closed) { row.push(cell); lines.push(row); }
  const headers=lines.shift();
  if (!headers?.length || new Set(headers).size !== headers.length) throw Error('CSV: empty or duplicate headers');
  const unknown=headers.filter(h => !fields.includes(h));
  if (unknown.length) throw Error(`CSV: unknown columns: ${unknown.join(', ')}`);
  return lines.filter(r => r.some(Boolean)).map((r,i) => {
    if (r.length !== headers.length) throw Error(`CSV: row ${i+2} has ${r.length} cells, expected ${headers.length}`);
    return Object.fromEntries(headers.map((h,j) => [h,r[j]]));
  });
}
export function toCSV(rows, fields = AD_FIELDS) {
  const quote = s => '"' + String(s ?? '').replaceAll('"','""') + '"';
  return fields.map(quote).join(',') + '\r\n' + rows.map(r => fields.map(k => quote(r[k])).join(',')).join('\r\n') + '\r\n';
}
