const GIST_API = 'https://api.github.com/gists/';

async function gistHeaders() {
  return {
    Authorization: 'Bearer ' + process.env.GIST_TOKEN,
    Accept: 'application/vnd.github+json',
  };
}

async function readGistFile(filename, fallback) {
  const gistId = process.env.GIST_ID;
  const token = process.env.GIST_TOKEN;
  if (!gistId || !token) throw new Error('GIST_ID of GIST_TOKEN ontbreekt');
  const res = await fetch(GIST_API + gistId, { headers: await gistHeaders() });
  if (!res.ok) throw new Error('Kon gist niet lezen (status ' + res.status + ')');
  const gist = await res.json();
  const file = gist.files && gist.files[filename];
  if (!file) return fallback;
  try {
    return JSON.parse(file.content || JSON.stringify(fallback));
  } catch (e) {
    return fallback;
  }
}

async function writeGistFile(filename, data) {
  const gistId = process.env.GIST_ID;
  const res = await fetch(GIST_API + gistId, {
    method: 'PATCH',
    headers: { ...(await gistHeaders()), 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: { [filename]: { content: JSON.stringify(data, null, 2) } } }),
  });
  if (!res.ok) throw new Error('Kon gist niet bijwerken (status ' + res.status + ')');
}

function extractJson(raw) {
  const start = raw.indexOf('{');
  if (start === -1) throw new Error('geen JSON-object gevonden in AI-antwoord');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = false; }
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  throw new Error('JSON leek afgekapt (onvolledig antwoord)');
}

function sanitizeJson(str) {
  let out = '';
  let inStr = false, esc = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { out += ch; inStr = false; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

// Begint de invoer met "camping ...", dan is dat de camping (tot de eerste komma/punt/regeleinde/streep).
function namedCamping(input) {
  const m = String(input || '').trim().match(/^camping\b[^,.;\n(]*?(?=\s+[-–—]\s|\s*[,.;\n(]|$)/i);
  const name = m ? m[0].trim() : '';
  const words = name.split(/\s+/);
  return words.length >= 2 && !/^(met|in|bij|aan|voor|op|nabij|rond|vlakbij|zonder|en|of|of)$/i.test(words[1]) ? name : '';
}

// Reviewcijfers alleen bewaren als ze uit Campz kwamen en geldig zijn (0-5); nooit een geschat cijfer tonen.
function cleanRating(v, fromCampz) {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return fromCampz && isFinite(n) && n > 0 && n <= 5 ? Math.round(n * 10) / 10 : null;
}
function cleanCount(v, fromCampz) {
  const n = parseInt(v, 10);
  return fromCampz && isFinite(n) && n > 0 ? n : null;
}


module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.status(200).json(await readGistFile('campz-refresh.json', {}));
      return;
    }
    // Resultaten van een Campz-controle (door Claude uitgevoerd via de Campz-connector) opslaan
    if (req.method !== 'POST') { res.status(405).end(); return; }
    const { password, results } = req.body || {};
    if (!password || password !== process.env.TIP_PASSWORD) { res.status(401).json({ error: 'Ongeldig wachtwoord' }); return; }
    if (!results || typeof results !== 'object') { res.status(400).json({ error: 'results is verplicht' }); return; }

    const num = (v, max) => { const n = parseFloat(v); return isFinite(n) && n > 0 && n <= max ? Math.round(n * 10) / 10 : null; };
    const side = o => ({ rating: num(o && o.rating, 5), reviews: num(o && o.reviews, 1e6) });
    const now = new Date().toISOString();
    const all = await readGistFile('campz-refresh.json', {});
    let saved = 0;
    for (const [title, p] of Object.entries(results)) {
      if (!p) continue;
      all[title] = {
        updatedAt: now,
        camping: side(p.camping), camperplaats: side(p.camperplaats),
        nieuw: (Array.isArray(p.nieuw) ? p.nieuw : []).slice(0, 3)
          .filter(x => x && x.naam && /^https:\/\/app\.campz\.app\//.test(x.url || ''))
          .map(x => ({ naam: String(x.naam).slice(0, 100), type: x.type === 'camperplaats' ? 'camperplaats' : 'camping', rating: num(x.rating, 5), reviews: num(x.reviews, 1e6), url: x.url })),
      };
      saved++;
    }
    await writeGistFile('campz-refresh.json', all);
    res.status(200).json({ ok: true, saved });
  } catch (e) {
    console.error('refresh-campz fout:', e.message);
    res.status(500).json({ error: e.message });
  }
};
