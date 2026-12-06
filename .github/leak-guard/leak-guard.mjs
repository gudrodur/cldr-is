#!/usr/bin/env node
// Public leak guard: fails when the current tree, or a commit in the scanned range, carries a reference that only
// makes sense inside the maintainer's private estate (a private repository name or slug, a home path, a seat or
// window number, an organisation name that is not this repository's own subject).
//
// GENERATED: this file and patterns.json beside it are written by the maintainer's export script; edit neither by
// hand. patterns.json holds the private names only as salted SHA-256 hashes, so this public copy can check for a
// name without spelling it. Output names the class and the location, never the matched text.
//
// Usage: node leak-guard.mjs [--patterns FILE] [--range FROM..TO] [--json]
//   default range: every commit reachable from HEAD and not from the bundle's `base` (the commit after which the
//   repository was fixed forward); --range FROM..TO scans that range instead (a pull request, a push).
//   The tree at HEAD is always scanned whole.
// Known limits: a name split by a line wrap or written in CamelCase is not found; a single-word repo
//   name is caught only as owner/name, in a URL and as name#N (it is as often an ordinary word); a hash hides a name
//   from a reader, not from a guesser. Accents, case, - _ and zero-width characters inside a name are normalised.
// Exit 0 = clean, 1 = hits, 2 = could not scan (no bundle, empty pattern sets, empty tree, unknown commit).
// Node built-ins only, so a hosted runner needs nothing installed.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = 2; // 2: repo names take - and _ only, orgExact set, fold table in the bundle; a v1 bundle or guard exits 2
const CLASSES = ['private-ref', 'private-slug', 'home-path', 'seat', 'org-name'];
const SET_NAMES = ['ref', 'refBare', 'slug', 'org', 'orgExact', 'homeUser', 'homeSuffix'];

const isWord = (c) => c !== undefined && /\w/.test(c);
const isAlnum = (c) => c !== undefined && /[A-Za-z0-9]/.test(c);
const isUniAlnum = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isUniLetter = (c) => c !== undefined && /\p{L}/u.test(c);
const isLetter = (c) => c !== undefined && /[A-Za-z]/.test(c);

/**
 * Fold accents and the ISNIC letters, keeping case: NFKD, drop combining and format marks, then the bundle's `fold` table
 * (þ→th, ð→d, æ→ae, ö→o; the export writes it from the maintainer's one table, so none is retyped here).
 * The same steps fold the scanned text and the names before hashing.
 */
export const makeFold = (table = {}) => (s) => {
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  let out = '';
  // NFKD, then drop combining marks and format characters (zero-width, soft hyphen).
  for (const c of s.normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '')) {
    const t = table[c.toLowerCase()];
    out += t === undefined ? c : c === c.toLowerCase() ? t : t[0].toUpperCase() + t.slice(1);
  }
  return out;
};

/** A name as hashed: lower case, with _ the same as - and, for an org or product name (ws), whitespace too. */
export const sepNorm = (s, ws = false) => s.toLowerCase().replace(ws ? /[_\s]/g : /_/g, '-');

/** The hash the export script uses: salt, set name and token (lower-cased for the case-insensitive sets). */
export const hashToken = (salt, set, token) => createHash('sha256').update(`${salt}\0${set}\0${token}`).digest('hex').slice(0, 32);

/** Compile a bundle into {classify(line) -> [{class, match}]}, one entry per class (the first hit), in CLASSES order. */
export function compile(bundle) {
  const sets = Object.fromEntries(SET_NAMES.map((k) => [k, new Set(bundle.sets?.[k] ?? [])]));
  const lengths = bundle.lengths ?? {};
  const foldText = makeFold(bundle.fold);
  // sep: 'repo' (_ is -), 'org' (_ and whitespace are -) or null (lower case only)
  const has = (set, token, fold = true, sep = null) => sets[set].has(hashToken(bundle.salt, set, sep ? sepNorm(token, sep === 'org') : fold ? token.toLowerCase() : token));
  const seat = new RegExp(bundle.seat, 'i');
  const url = /https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/([\w.-]+)\/(?:(?:issues|pull)\/\d+|(?:commit|blob|tree)\/[\w./-]+)/gi;
  const qualified = /(?<![\w./-])[\w.-]+\/([\w.-]+)(?=#\d+\b|@[0-9a-f]{7,40}\b)/gi;
  const bare = /(?<![\w./-])([\w.-]+)(?=#\d+\b|@[0-9a-f]{7,40}\b)/gi;
  const homeAbs = /\/(?:home|Users)\/(\w+)/g;
  const homeRel = /(?<![\w.~])(?:~|\$\{?HOME\}?)\//g;

  // A token of one of the set's lengths starting at i, with the class's boundary on each side. Every name starts
  // with an ASCII letter or digit (the export asserts it), so no other position can start one.
  const atLengths = (line, set, okBefore, okAfter, sep = null) => {
    for (let i = 0; i < line.length; i++) {
      if (!isAlnum(line[i]) || !okBefore(line[i - 1])) continue;
      for (const n of lengths[set] ?? []) {
        if (i + n > line.length || !okAfter(line[i + n])) continue;
        const tok = line.slice(i, i + n);
        if (has(set, tok, true, sep)) return tok;
      }
    }
    return null;
  };
  const firstCapture = (re, line, set, fold = true) => {
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) if (has(set, m[1], fold)) return m[0];
    return null;
  };
  const finders = {
    'private-ref': (l) => firstCapture(url, l, 'ref') ?? firstCapture(qualified, l, 'ref') ?? firstCapture(bare, l, 'refBare'),
    'private-slug': (l) => atLengths(l, 'slug', (c) => !(isWord(c) || c === '-'), (c) => !(isWord(c) || c === '-'), 'repo'),
    'home-path': (l) => {
      const abs = firstCapture(homeAbs, l, 'homeUser', false);
      if (abs) return abs;
      homeRel.lastIndex = 0;
      for (const m of l.matchAll(homeRel)) {
        const at = m.index + m[0].length;
        for (const n of lengths.homeSuffix ?? []) {
          const tok = l.slice(at, at + n);
          if (tok.length === n && isWord(tok[n - 1]) !== isWord(l[at + n]) && has('homeSuffix', tok, false)) return m[0] + tok;
        }
      }
      return null;
    },
    seat: (l) => seat.exec(l)?.[0] ?? null,
    // An org that is also an ordinary accented word is looked up on the unfolded line (its own spelling only).
    'org-name': (l, raw) => atLengths(l, 'org', (c) => !isAlnum(c), (c) => !isLetter(c), 'org')
      ?? atLengths(raw, 'orgExact', (c) => !isUniAlnum(c), (c) => !isUniLetter(c), 'org'),
  };
  return {
    classify(rawLine) {
      const line = foldText(rawLine);
      const out = [];
      for (const c of CLASSES) {
        const match = finders[c](line, rawLine);
        if (match != null) out.push({ class: c, match });
      }
      return out;
    },
  };
}

const git = (dir, args, opts = {}) => execFileSync('git', ['-C', dir, ...args], { maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...opts });

function treeFiles(dir, maxBytes) {
  const entries = git(dir, ['ls-tree', '-r', '-z', 'HEAD']).toString('utf8').split('\0').filter(Boolean).map((l) => {
    const [meta, p] = l.split('\t');
    const [, type, sha] = meta.split(' ');
    return { p, type, sha };
  }).filter((e) => e.type === 'blob');
  if (!entries.length) return [];
  const buf = git(dir, ['cat-file', '--batch'], { input: entries.map((e) => e.sha).join('\n') + '\n' });
  const out = [];
  let off = 0;
  for (const e of entries) {
    const nl = buf.indexOf(10, off);
    const size = Number(buf.subarray(off, nl).toString().split(' ')[2]);
    const body = buf.subarray(nl + 1, nl + 1 + size);
    off = nl + 1 + size + 1;
    if (size <= maxBytes && !body.includes(0)) out.push({ path: e.p, text: body.toString('utf8') });
  }
  return out;
}

/** Scan the tree at HEAD and the commits of `revs`; returns {hits, allowed, scanned}. */
export function scanRepo({ dir, bundle, revs }) {
  const { classify } = compile(bundle);
  const allow = bundle.allow ?? [];
  const hits = [];
  const allowed = [];
  const files = treeFiles(dir, bundle.maxFileBytes ?? 2000000);
  for (const f of files) {
    f.text.split('\n').forEach((line, i) => {
      for (const h of classify(line)) {
        const hit = { class: h.class, where: 'tree', path: f.path, line: i + 1 };
        const a = allow.find((x) => x.path === f.path && x.class === h.class && x.match === hashToken(bundle.salt, 'allow', h.match));
        if (a) allowed.push({ ...hit, reason: a.reason }); else hits.push(hit);
      }
    });
  }
  let commits = 0;
  for (const m of git(dir, ['log', '--format=%x01%H%n%B', ...revs]).toString('utf8').split('\x01').filter(Boolean)) {
    const [sha, ...rest] = m.split('\n');
    commits++;
    rest.forEach((line, i) => { for (const h of classify(line)) hits.push({ class: h.class, where: 'commit-message', sha, line: i + 1 }); });
  }
  let sha = null;
  let file = null;
  for (const l of git(dir, ['log', '-p', '-U0', '--no-color', '--no-ext-diff', '--format=%x01%H', ...revs]).toString('utf8').split('\n')) {
    if (l.startsWith('\x01')) { sha = l.slice(1); file = null; continue; }
    if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); continue; }
    if (l.startsWith('+') && !l.startsWith('+++')) for (const h of classify(l.slice(1))) hits.push({ class: h.class, where: 'history', sha, path: file });
  }
  return { hits, allowed, scanned: { files: files.length, commits } };
}

const locationOf = (h) => (h.where === 'tree' ? `${h.path}:${h.line}`
  : h.where === 'commit-message' ? `${h.sha.slice(0, 10)} message:${h.line}` : `${h.sha.slice(0, 10)} ${h.path ?? ''}`);

/** Validate a bundle; returns an error message or null. */
function bundleError(b) {
  if (b?.version !== VERSION) return `pattern bundle version ${b?.version} is not ${VERSION}`;
  if (typeof b.salt !== 'string' || !b.salt) return 'pattern bundle has no salt';
  if (!/^[0-9a-f]{40}$/.test(b.base ?? '')) return 'pattern bundle has no 40-char base sha';
  if (typeof b.seat !== 'string' || !b.seat) return 'pattern bundle has no seat pattern';
  // A guard whose private sets are empty matches nothing and would pass anything: that is not a pass.
  for (const k of ['ref', 'slug']) if (!Array.isArray(b.sets?.[k]) || b.sets[k].length === 0) return `pattern set ${k} is empty`;
  return null;
}

export async function main(argv, { cwd = process.cwd(), io = { out: console.log, err: console.error } } = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let patterns = path.join(here, 'patterns.json');
  let range = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--patterns') patterns = argv[++i];
    else if (argv[i] === '--range') range = argv[++i];
    else if (argv[i] === '--json') json = true;
    else { io.err(`leak-guard: unknown argument ${argv[i]}`); return 2; }
  }
  let bundle;
  try { bundle = JSON.parse(fs.readFileSync(patterns, 'utf8')); } catch (e) { io.err(`leak-guard: could not read ${patterns}: ${e.message}`); return 2; }
  const bad = bundleError(bundle);
  if (bad) { io.err(`leak-guard: ${bad}`); return 2; }
  let revs;
  if (range) {
    const m = /^([^.\s]+)\.\.([^.\s]+)$/.exec(range);
    if (!m) { io.err('leak-guard: --range must be FROM..TO'); return 2; }
    revs = [`${m[1]}..${m[2]}`];
    for (const r of [m[1], m[2]]) {
      try { git(cwd, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]); } catch { io.err(`leak-guard: ${r} is not a commit here`); return 2; }
    }
  } else {
    try { git(cwd, ['cat-file', '-e', `${bundle.base}^{commit}`]); } catch { io.err(`leak-guard: base ${bundle.base.slice(0, 10)} is not in this clone (fetch-depth 0?)`); return 2; }
    revs = ['HEAD', '--not', bundle.base];
  }
  let r;
  try { r = scanRepo({ dir: cwd, bundle, revs }); } catch (e) { io.err(`leak-guard: could not scan: ${e.message}`); return 2; }
  if (r.scanned.files === 0) { io.err('leak-guard: the tree at HEAD has no text files (empty evidence, not a pass)'); return 2; }
  if (json) io.out(JSON.stringify({ repo: bundle.repo, revs, ...r }, null, 2));
  else {
    io.out(`leak-guard: ${bundle.repo}: scanned ${r.scanned.files} files and ${r.scanned.commits} commits (${revs.join(' ')}); hits: ${r.hits.length}`);
    for (const h of r.hits) {
      io.out(`  ${h.class}\t${locationOf(h)}`);
      if (process.env.GITHUB_ACTIONS && h.where === 'tree') io.out(`::error file=${h.path},line=${h.line}::private reference (${h.class})`);
    }
    for (const h of r.allowed) io.out(`  ${h.class}\t${locationOf(h)}\tallowed: ${h.reason}`);
  }
  if (r.hits.length) return 1;
  io.out('leak-guard: clean');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
