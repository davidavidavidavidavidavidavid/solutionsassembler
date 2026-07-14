import { renderMath } from './katex-render.js';
import { initPdfRenderer, loadPdfDocument, renderPdfPageImmediately } from './pdf-renderer.js';

// Category label → CSS tag class (actual classes from style.css)
const CATEGORY_CSS = {
  'Connection':    'connections',
  'Tip':           'prompt',
  'Hint':          'prompt',
  'Solution':      'full-solution',
  'Full Solution': 'full-solution',
  'Strategy':      'look-out',
};

// ── State ─────────────────────────────────────────────────────────────────
let parsedLessons     = null;
let pdfLoaded         = false;
let lessonOffsets     = {};
let mappingApplied    = false;
let coverPagesSkipped = 2;
let pendingRenders    = 0;
window.asmRendering   = false;

// ── Text parser ───────────────────────────────────────────────────────────
//
// Accepts both plain ("Lesson N", "Page N:") and markdown ("### Lesson N",
// "**Page N**:") formats. Entries are "[Category] text" lines; continuation
// lines (not starting with a new marker) are appended to the current entry.

function parseSolutionsText(rawText) {
  const text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const LESSON_RE = /^(?:#{1,3}\s*)?Lesson\s+(\S+)/i;
  const PAGE_RE   = /^(?:\*\*)?Pages?\s+([\d][\d\-–]*)(?:\*\*)?:?\s*(.*)/i;
  const ENTRY_RE  = /^\[([^\]]+)\]\s*(.*)/;
  // Hard page-break markers: ---, —, or ___ (3+ of each)
  const BREAK_RE  = /^(?:-{3,}|—+|_{3,})$/;

  const lessons       = [];
  let   currentLesson = null;
  let   currentPages  = [];
  let   currentEntry  = null;
  let   pendingBreak  = false;

  function getOrCreatePage(lesson, num) {
    let pg = lesson.pages.find(p => p.pageNum === num);
    if (!pg) { pg = { pageNum: num, entries: [] }; lesson.pages.push(pg); }
    return pg;
  }

  function parseRange(str) {
    const m = str.match(/^(\d+)[–-](\d+)$/);
    if (m) {
      const a = parseInt(m[1]), b = parseInt(m[2]);
      return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
    }
    const n = parseInt(str);
    return isNaN(n) ? [] : [n];
  }

  function commitEntry() {
    if (!currentEntry) return;
    const e = { category: currentEntry.category, text: currentEntry.text.trim() };
    currentPages.forEach(pg => pg.entries.push({ ...e }));
    currentEntry = null;
  }

  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const lessonMatch = trimmed.match(LESSON_RE);
    const pageMatch   = trimmed.match(PAGE_RE);
    const entryMatch  = trimmed.match(ENTRY_RE);

    if (trimmed.match(BREAK_RE)) {
      commitEntry();
      pendingBreak = true;
    } else if (lessonMatch) {
      commitEntry();
      pendingBreak = false; // lesson boundary supersedes any pending break
      currentLesson = { num: lessonMatch[1], pages: [] };
      lessons.push(currentLesson);
      currentPages = [];
    } else if (pageMatch && currentLesson) {
      commitEntry();
      const nums = parseRange(pageMatch[1]);
      currentPages = nums.map(n => getOrCreatePage(currentLesson, n));
      if (pendingBreak && currentPages.length > 0) {
        currentPages[0].forceBreakBefore = true;
        pendingBreak = false;
      }
      currentLesson.pages.sort((a, b) => a.pageNum - b.pageNum);
      const rest = pageMatch[2].trim();
      if (rest) {
        const inline = rest.match(ENTRY_RE);
        if (inline) currentEntry = { category: inline[1], text: inline[2].trim() };
      }
    } else if (entryMatch && currentPages.length > 0) {
      commitEntry();
      currentEntry = { category: entryMatch[1], text: entryMatch[2].trim() };
    } else if (currentEntry && !lessonMatch && !pageMatch) {
      currentEntry.text += (currentEntry.text ? '\n' : '') + trimmed;
    }
  }

  commitEntry();

  if (lessons.length === 0 && currentLesson === null) {
    console.warn('[Assembler] No "Lesson N" markers found — wrapping as Lesson 1');
    return parseSolutionsText('Lesson 1\n' + rawText);
  }

  return lessons;
}

// Like parseSolutionsText but accepts an array of {type:'text'|'image', ...} items
// from a Google Docs HTML export. Images are interleaved into pg.entries in document order.
function parseSolutionsItems(items) {
  const LESSON_RE = /^(?:#{1,3}\s*)?Lesson\s+(\S+)/i;
  const PAGE_RE   = /^(?:\*\*)?Pages?\s+([\d][\d\-–]*)(?:\*\*)?:?\s*(.*)/i;
  const ENTRY_RE  = /^\[([^\]]+)\]\s*(.*)/;
  const BREAK_RE  = /^(?:-{3,}|—+|_{3,})$/;

  const lessons       = [];
  let   currentLesson = null;
  let   currentPages  = [];
  let   currentEntry  = null;
  let   pendingBreak  = false;

  function getOrCreatePage(lesson, num) {
    let pg = lesson.pages.find(p => p.pageNum === num);
    if (!pg) { pg = { pageNum: num, entries: [] }; lesson.pages.push(pg); }
    return pg;
  }

  function parseRange(str) {
    const m = str.match(/^(\d+)[–-](\d+)$/);
    if (m) {
      const a = parseInt(m[1]), b = parseInt(m[2]);
      return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
    }
    const n = parseInt(str);
    return isNaN(n) ? [] : [n];
  }

  function commitEntry() {
    if (!currentEntry) return;
    const e = { type: 'text', category: currentEntry.category, text: currentEntry.text.trim() };
    currentPages.forEach(pg => pg.entries.push({ ...e }));
    currentEntry = null;
  }

  function processLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    const lessonMatch = trimmed.match(LESSON_RE);
    const pageMatch   = trimmed.match(PAGE_RE);
    const entryMatch  = trimmed.match(ENTRY_RE);

    if (trimmed.match(BREAK_RE)) {
      commitEntry();
      pendingBreak = true;
    } else if (lessonMatch) {
      commitEntry();
      pendingBreak = false;
      currentLesson = { num: lessonMatch[1], pages: [] };
      lessons.push(currentLesson);
      currentPages = [];
    } else if (pageMatch && currentLesson) {
      commitEntry();
      const nums = parseRange(pageMatch[1]);
      currentPages = nums.map(n => getOrCreatePage(currentLesson, n));
      if (pendingBreak && currentPages.length > 0) {
        currentPages[0].forceBreakBefore = true;
        pendingBreak = false;
      }
      currentLesson.pages.sort((a, b) => a.pageNum - b.pageNum);
      const rest = pageMatch[2].trim();
      if (rest) {
        const inline = rest.match(ENTRY_RE);
        if (inline) currentEntry = { category: inline[1], text: inline[2].trim() };
      }
    } else if (entryMatch && currentPages.length > 0) {
      commitEntry();
      currentEntry = { category: entryMatch[1], text: entryMatch[2].trim() };
    } else if (currentEntry && !lessonMatch && !pageMatch) {
      currentEntry.text += (currentEntry.text ? '\n' : '') + trimmed;
    }
  }

  for (const item of items) {
    if (item.type === 'image') {
      commitEntry(); // flush any pending text entry before inserting image in sequence
      currentPages.forEach(pg => {
        pg.entries.push({
          type: 'image',
          src: item.src,
          docWidth:  item.docWidth  || 200,
          docHeight: item.docHeight || 200,
        });
      });
    } else {
      const text = (item.content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      for (const line of text.split('\n')) processLine(line);
    }
  }

  commitEntry();

  if (lessons.length === 0 && currentLesson === null) {
    console.warn('[Assembler] No "Lesson N" markers found — wrapping as Lesson 1');
    const allText = items.filter(i => i.type === 'text').map(i => i.content).join('\n');
    return parseSolutionsText('Lesson 1\n' + allText);
  }

  return lessons;
}

// ── File helpers ──────────────────────────────────────────────────────────

function extractDocId(url) {
  const trimmed = url.trim();
  const m = trimmed.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]+$/.test(trimmed)) return trimmed;
  return null;
}

function getBoldClasses(styleBlock) {
  const boldClasses = new Set();
  const rules = styleBlock.matchAll(/\.([\w]+)\{([^}]+)\}/g);
  for (const rule of rules) {
    if (rule[2].includes('font-weight:700')) {
      boldClasses.add(rule[1]);
    }
  }
  return boldClasses;
}

function htmlParaToMarkdown(el, boldClasses) {
  let result = '';
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent;
    } else if (node.nodeName === 'SPAN') {
      const isBold = boldClasses && [...node.classList].some(c => boldClasses.has(c));
      const isUnderline = (node.style?.textDecoration || '').includes('underline');
      let text = node.textContent;
      if (isBold) text = '**' + text + '**';
      if (isUnderline) text = '__' + text + '__';
      result += text;
    } else if (node.nodeName === 'A') {
      result += node.textContent;
    } else {
      result += node.textContent;
    }
  }
  return result.trim();
}

function getDocImageDimensions(imgElement) {
  const style = imgElement.getAttribute('style') || '';
  const wMatch = style.match(/width:\s*([\d.]+)px/);
  const hMatch = style.match(/height:\s*([\d.]+)px/);
  if (wMatch && hMatch) {
    return { width: parseFloat(wMatch[1]), height: parseFloat(hMatch[1]) };
  }
  return {
    width:  parseFloat(imgElement.getAttribute('width')  || 200),
    height: parseFloat(imgElement.getAttribute('height') || 200),
  };
}

function extractContentItems(htmlDoc) {
  // Remove comment divs and inline comment reference superscripts
  htmlDoc.querySelectorAll('div.c10').forEach(div => div.remove());
  htmlDoc.querySelectorAll('sup a[href^="#cmnt"]').forEach(el => el.closest('sup')?.remove());

  // Parse bold classes from the document's <style> block
  const styleEl = htmlDoc.querySelector('style');
  const boldClasses = styleEl ? getBoldClasses(styleEl.textContent) : new Set();

  const items = [];
  const blocks = htmlDoc.body ? htmlDoc.body.querySelectorAll('p, h1, h2, h3, li') : [];
  for (const el of blocks) {
    if (el.tagName === 'LI') {
      const text = htmlParaToMarkdown(el, boldClasses).trim();
      if (text) items.push({ type: 'text', content: '- ' + text });
      continue;
    }
    const imgs = el.querySelectorAll('img');
    if (imgs.length > 0) {
      for (const img of imgs) {
        if (img.src) {
          const { width: docWidth, height: docHeight } = getDocImageDimensions(img);
          items.push({ type: 'image', src: img.src, alt: img.alt || '', docWidth, docHeight });
        }
      }
    } else {
      const rawLine = htmlParaToMarkdown(el, boldClasses);
      const cleanedLine = rawLine.replace(/\*{4}(Pages?\s+[\d\-–,\s]+)\*\*\s*\*\*/gi, '**$1**');
      if (cleanedLine) items.push({ type: 'text', content: cleanedLine });
    }
  }
  return items;
}

function fileToText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload  = e => resolve(e.target.result);
    r.onerror = reject;
    r.readAsText(file);
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload  = e => resolve(e.target.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// ── Status bar ────────────────────────────────────────────────────────────

function setStatus(msg) {
  const el = document.getElementById('asm-status');
  if (el) el.textContent = msg;
}

function updateStatus() {
  const parts = [];
  if (parsedLessons) {
    const pages = parsedLessons.reduce((s, l) => s + l.pages.length, 0);
    parts.push(`${parsedLessons.length} lesson${parsedLessons.length !== 1 ? 's' : ''}, ${pages} pages`);
  }
  if (pdfLoaded) parts.push('PDF loaded');
  setStatus(parts.join(' · ') || 'No file loaded');
}

// ── File loading ──────────────────────────────────────────────────────────

async function handleTextFile(file) {
  try {
    const text = await fileToText(file);
    parsedLessons = parseSolutionsText(text);

    if (parsedLessons.length === 0) {
      setStatus('No lessons found — check format');
      return;
    }

    updateStatus();
    showMappingPanel();
  } catch (e) {
    console.error('[Assembler] Error reading text file:', e);
    setStatus('Error reading file: ' + e.message);
  }
}

async function handleDocUrl() {
  const input = document.getElementById('doc-url-input');
  const url   = (input?.value || '').trim();
  if (!url) return;

  const docId = extractDocId(url);
  if (!docId) {
    setStatus('Invalid Google Doc URL');
    return;
  }

  const exportUrl = `https://docs.google.com/document/d/${docId}/export?format=html`;

  setStatus('Fetching doc…');
  let htmlText;
  try {
    const resp = await fetch(exportUrl);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    htmlText = await resp.text();
  } catch (e) {
    setStatus("Could not load doc. Make sure it is shared as 'Anyone with the link can view'.");
    return;
  }

  setStatus('Parsing…');
  const parser  = new DOMParser();
  const htmlDoc = parser.parseFromString(htmlText, 'text/html');
  const items   = extractContentItems(htmlDoc);

  parsedLessons = parseSolutionsItems(items);

  if (parsedLessons.length === 0) {
    setStatus('No lessons found — check format');
    return;
  }

  const totalPages = parsedLessons.reduce((s, l) => s + l.pages.length, 0);
  setStatus(`Loaded: ${parsedLessons.length} lessons, ${totalPages} pages`);
  showMappingPanel();
}

async function handlePdfFile(file) {
  setStatus('Loading PDF…');
  try {
    const base64 = await fileToBase64(file);
    const result = await loadPdfDocument(base64);
    pdfLoaded = true;
    updateStatus();

    if (mappingApplied) {
      renderAll();
    }
  } catch (e) {
    console.error('[Assembler] Error loading PDF:', e);
    setStatus('Error loading PDF: ' + e.message);
  }
}

// ── Mapping panel ─────────────────────────────────────────────────────────

function computeDefaultOffsets(lessons) {
  const offsets  = {};
  let   nextPage = 1;
  for (const lesson of lessons) {
    offsets[lesson.num] = nextPage;
    const maxPg = lesson.pages.length ? Math.max(...lesson.pages.map(p => p.pageNum)) : 0;
    nextPage += maxPg;
  }
  return offsets;
}

function showMappingPanel() {
  if (!parsedLessons) return;

  let panel = document.getElementById('mapping-panel');
  if (panel) panel.remove();

  panel = document.createElement('div');
  panel.id = 'mapping-panel';

  const h3 = document.createElement('h3');
  h3.textContent = 'Lesson → PDF Starting Page';
  panel.appendChild(h3);

  // Global cover-page offset row
  const coverRow = document.createElement('div');
  coverRow.className = 'mapping-row';
  const coverLbl = document.createElement('label');
  coverLbl.textContent = 'Cover pages to skip';
  coverLbl.style.width = 'auto';
  coverLbl.style.marginRight = '8px';
  const coverInput = document.createElement('input');
  coverInput.type  = 'number';
  coverInput.min   = '0';
  coverInput.value = String(coverPagesSkipped);
  coverInput.id    = 'cover-pages-input';
  coverRow.append(coverLbl, coverInput);
  panel.appendChild(coverRow);

  const divider = document.createElement('hr');
  divider.style.cssText = 'border:none;border-top:1px solid #eee;margin:8px 0';
  panel.appendChild(divider);

  const defaults = computeDefaultOffsets(parsedLessons);
  for (const lesson of parsedLessons) {
    const row = document.createElement('div');
    row.className = 'mapping-row';

    const lbl = document.createElement('label');
    lbl.textContent = 'Lesson ' + lesson.num;

    const info = document.createElement('span');
    info.textContent = 'Starting PDF page:';

    const input = document.createElement('input');
    input.type              = 'number';
    input.min               = '1';
    input.value             = String(defaults[lesson.num] ?? 1);
    input.dataset.lessonNum = lesson.num;

    row.append(lbl, info, input);
    panel.appendChild(row);
  }

  const btn = document.createElement('button');
  btn.id          = 'btn-apply-mapping';
  btn.textContent = 'Apply mapping and render';
  btn.addEventListener('click', applyMapping);
  panel.appendChild(btn);

  const canvas = document.getElementById('canvas');
  canvas.insertBefore(panel, canvas.firstChild);
}

function applyMapping() {
  if (!parsedLessons || parsedLessons.length === 0) return;

  coverPagesSkipped = Math.max(0, parseInt(document.getElementById('cover-pages-input')?.value) || 0);
  lessonOffsets = {};
  document.querySelectorAll('#mapping-panel input[data-lesson-num]').forEach(input => {
    lessonOffsets[input.dataset.lessonNum] = Math.max(1, parseInt(input.value) || 1);
  });

  mappingApplied = true;
  try {
    renderAll();
  } catch(e) {
    console.error('[Assembler] Render error:', e);
    setStatus('Render error — see console');
  }
}

// ── Layout algorithm ──────────────────────────────────────────────────────

const ONE_UP_CHAR_CAPACITY = 2400;

function charCount(page, cellWidth = 280) {
  const entries = page.entries;
  let s = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type === 'image') {
      if (i + 1 < entries.length && entries[i + 1].type === 'image') {
        const h1 = e.docHeight || 200;
        const h2 = entries[i + 1].docHeight || 200;
        const maxH = Math.max(h1, h2);
        const w1 = e.docWidth || 200;
        const w2 = entries[i + 1].docWidth || 200;
        const halfW = cellWidth / 2;
        s += Math.round((maxH / w1) * halfW * 3) + Math.round((maxH / w2) * halfW * 3);
        i++;
      } else {
        const docWidth  = e.docWidth  || 200;
        const docHeight = e.docHeight || 200;
        s += Math.round((docHeight / docWidth) * cellWidth * 3);
      }
    } else {
      s += (e.text || '').length;
    }
  }
  return s;
}

function splitForOneUp(allEntries) {
  const TR_CAPACITY     = 800;
  const BOTTOM_CAPACITY = 1600; // continuation chunks: full bottom row width
  const trEntries     = [];
  const bottomEntries = [];
  const overflow      = []; // array of entry arrays for continuation pages
  let count = 0;
  let overflowCount = 0;

  for (const entry of allEntries) {
    const entryCount = entry.type === 'image'
      ? Math.round(((entry.docHeight || 200) / (entry.docWidth || 200)) * 310 * 3)
      : (entry.text || '').length;

    if (count < TR_CAPACITY) {
      trEntries.push(entry);
    } else if (count < ONE_UP_CHAR_CAPACITY) {
      bottomEntries.push(entry);
    } else {
      // Bin overflow into continuation chunks
      if (overflow.length === 0 || overflowCount + entryCount > BOTTOM_CAPACITY) {
        overflow.push([]);
        overflowCount = 0;
      }
      overflow[overflow.length - 1].push(entry);
      overflowCount += entryCount;
    }
    count += entryCount;
  }
  return { trEntries, bottomEntries, overflow };
}

function splitPageEntries(allEntries, capacity, cellWidth) {
  const chunks = [[]];
  let count = 0;
  for (const entry of allEntries) {
    const entryCount = entry.type === 'image'
      ? Math.round(((entry.docHeight || 200) / (entry.docWidth || 200)) * cellWidth * 3)
      : (entry.text || '').length;
    if (count + entryCount > capacity && chunks[chunks.length - 1].length > 0) {
      chunks.push([]);
      count = 0;
    }
    chunks[chunks.length - 1].push(entry);
    count += entryCount;
  }
  return chunks;
}

function groupPages(pages) {
  const groups    = [];
  let   remaining = [...pages];

  while (remaining.length > 0) {
    // Stop collecting at a forceBreakBefore boundary (for i > 0)
    const takeUpTo = (n) => {
      const result = [];
      for (let i = 0; i < remaining.length && result.length < n; i++) {
        if (i > 0 && remaining[i].forceBreakBefore) break;
        result.push(remaining[i]);
      }
      return result;
    };
    const sum4 = (arr) => arr.reduce((s, p) => s + charCount(p, 0),   0);
    const sum3 = (arr) => arr.reduce((s, p) => s + charCount(p, 310), 0);
    const sum2 = (arr) => arr.reduce((s, p) => s + charCount(p, 620), 0);

    const g4 = takeUpTo(4);
    if (g4.length === 4 && sum4(g4) === 0)  { groups.push({ layout: 4, pages: g4 }); remaining = remaining.slice(g4.length); continue; }
    const g3 = takeUpTo(3);
    if (g3.length === 3 && sum3(g3) < 800)  { groups.push({ layout: 3, pages: g3 }); remaining = remaining.slice(g3.length); continue; }
    const g2 = takeUpTo(2);
    if (g2.length === 2 && sum2(g2) < 1600) { groups.push({ layout: 2, pages: g2 }); remaining = remaining.slice(g2.length); continue; }
    groups.push({ layout: 1, pages: [remaining[0]] });
    remaining = remaining.slice(1);
  }

  return groups;
}

// ── DOM builders ──────────────────────────────────────────────────────────

// Captures problem label (number, range, comma-list, or ALL) and optional stars.
const PROB_NUM_RE = /^(?:Problems?\s+)?(ALL|[\d][\d\s,–-]*)(\*{0,3})\s*[:.]\s*/i;

function buildGradeUnitLabel(input) {
  if (!input) return 'BEAST ACADEMY · SOLUTIONS';
  const gradeM = input.match(/grade\s+(\S+)/i);
  const unitM  = input.match(/unit\s+(\S+)/i);
  if (gradeM && unitM) {
    const g = gradeM[1].replace(/[,;]$/, '');
    const u = unitM[1].replace(/[,;]$/, '');
    return `GRADE ${g} · UNIT ${u} · SOLUTIONS`;
  }
  if (unitM) return `UNIT ${unitM[1].replace(/[,;]$/, '')} · SOLUTIONS`;
  return input.toUpperCase() + ' · SOLUTIONS';
}

function isSectionEntry(entry) {
  const c = (entry.category || '').trim().toLowerCase();
  return c === 'section' || c.startsWith('section:') || c.startsWith('section ');
}

function getSectionTitle(entry) {
  const c = entry.category.trim();
  if (c.toLowerCase().startsWith('section:')) return c.slice(c.indexOf(':') + 1).trim() || entry.text.trim();
  return entry.text.trim() || c;
}

function markdownToHtml(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<u>$1</u>');
}

function buildTextEl(rawText) {
  const div = document.createElement('span');
  div.className = 'sol-text';
  // Replace literal \n with actual newline, convert standalone fractions to KaTeX
  const processed = rawText
    .replace(/\\n/g, '\n')
    .replace(/(\d+)\/(\d+)(?![\d/])/g, (_, n, d) => `$\\frac{${n}}{${d}}$`);
  const lines = processed.split('\n').filter(l => l !== '');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^[*\-] /.test(line)) {
      const ul = document.createElement('ul');
      while (i < lines.length && /^[*\-] /.test(lines[i])) {
        const li = document.createElement('li');
        li.innerHTML = markdownToHtml(lines[i].slice(2));
        ul.appendChild(li);
        i++;
      }
      div.appendChild(ul);
    } else {
      const span = document.createElement('span');
      span.innerHTML = markdownToHtml(line);
      div.appendChild(span);
      i++;
      if (i < lines.length) div.appendChild(document.createElement('br'));
    }
  }
  return div;
}

function renderInlineImage({ src, docWidth, docHeight }, cellWidthPx) {
  const docContentWidthPt = 468;
  const scale       = cellWidthPx / docContentWidthPt;
  const renderWidth = Math.min(docWidth * scale, cellWidthPx);
  const img = document.createElement('img');
  img.src = src;
  img.style.width    = renderWidth + 'px';
  img.style.height   = 'auto';
  img.style.maxWidth = '100%';
  img.style.display  = 'block';
  img.style.margin   = '4px 0';
  return img;
}

function buildSolutionsDiv(pages, sectionState, outputPageIdx) {
  const sols = document.createElement('div');
  sols.className = 'asm-solutions';

  for (const pg of pages) {
    if (pg.entries.length === 0) continue;

    // Collect ordered groups preserving document order: images, sections, and prob groups.
    const groups = [];
    for (const entry of pg.entries) {
      if (entry.type === 'image') {
        groups.push({ type: 'image', imgData: entry });
        continue;
      }
      if (isSectionEntry(entry)) {
        groups.push({ type: 'section', title: getSectionTitle(entry) });
        continue;
      }
      const body  = entry.text || '';
      const m     = body.match(PROB_NUM_RE);
      const num   = m ? m[1].trim() : null;
      const key   = m ? (num + m[2]) : null;
      const after = m ? body.slice(m[0].length).trim() : body;
      const last  = groups[groups.length - 1];
      if (key && last && last.type === 'prob' && last.key === key) {
        last.entries.push({ category: entry.category, text: after });
      } else {
        groups.push({
          type:    'prob',
          key,
          num,
          stars:   m ? m[2] : '',
          entries: [{ category: entry.category, text: after }],
        });
      }
    }

    const cellWidthPx = sols.getBoundingClientRect().width || 280;
    const hasRealEntries = groups.some(g => g.type === 'prob');

    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi];
      if (grp.type === 'image') {
        const next = groups[gi + 1];
        if (next && next.type === 'image') {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex; gap:6px; margin:4px 0;';
          row.appendChild(renderInlineImage(grp.imgData, (cellWidthPx - 6) / 2));
          row.appendChild(renderInlineImage(next.imgData, (cellWidthPx - 6) / 2));
          sols.appendChild(row);
          gi++; // skip next, already rendered
        } else {
          const wrapper = document.createElement('div');
          wrapper.className = 'asm-inline-img';
          wrapper.appendChild(renderInlineImage(grp.imgData, cellWidthPx));
          sols.appendChild(wrapper);
        }
        continue;
      }
      if (grp.type === 'section') {
        if (!hasRealEntries) continue;
        // Show title if different, or if this is a new output page
        if (grp.title !== sectionState.lastTitle || outputPageIdx !== sectionState.lastOutputPageIdx) {
          const el = document.createElement('div');
          el.className   = 'asm-section-title';
          el.textContent = grp.title;
          sols.appendChild(el);
          sectionState.lastTitle         = grp.title;
          sectionState.lastOutputPageIdx = outputPageIdx;
        }
      } else {
        const probGroup = document.createElement('div');
        probGroup.className = 'asm-prob-group';

        grp.entries.forEach((e, idx) => {
          const line = document.createElement('div');
          line.className = 'asm-entry-line';
          if (idx === 0 && grp.num) {
            const numSpan = document.createElement('span');
            numSpan.className   = 'asm-prob-num';
            const label = /^all$/i.test(grp.num) ? 'ALL' : grp.num;
            numSpan.textContent = label + '.' + grp.stars.replace(/\*/g, '★');
            line.appendChild(numSpan);
          }
          const tagSpan = document.createElement('span');
          tagSpan.className   = 'asm-tag-word';
          tagSpan.textContent = e.category + ':';
          line.appendChild(tagSpan);
          if (e.text) line.appendChild(buildTextEl(e.text));
          probGroup.appendChild(line);
        });

        sols.appendChild(probGroup);
      }
    }
  }

  return sols;
}

function buildOutputPage(lesson, group, sectionState, outputPageIdx) {
  const unitInput = (document.getElementById('unit-title-input')?.value || '').trim();
  const offset    = lessonOffsets[lesson.num] ?? 1;

  // ── Page shell ──
  const page = document.createElement('div');
  page.className = 'asm-page';

  // ── Plain text header ──
  const header = document.createElement('div');
  header.className = 'asm-header';
  const gradeEl = document.createElement('span');
  gradeEl.className   = 'asm-header-grade';
  gradeEl.textContent = buildGradeUnitLabel(unitInput);
  const lessonEl = document.createElement('span');
  lessonEl.className   = 'asm-header-lesson';
  lessonEl.textContent = `Lesson ${String(lesson.num).replace(/:$/, '')}`;
  header.append(gradeEl, lessonEl);
  page.appendChild(header);

  // ── 2×2 grid (fills all remaining page height) ──
  const grid = document.createElement('div');
  grid.className = 'asm-grid';
  page.appendChild(grid);

  const pn = group.pages.map(pg => coverPagesSkipped + offset + pg.pageNum - 1);

  function makeImgCell(pdfPageNum) {
    const cell = document.createElement('div');
    cell.className = 'asm-cell';
    if (!pdfLoaded) {
      const ph = document.createElement('div');
      ph.className   = 'pdf-placeholder';
      ph.textContent = 'Load PDF';
      cell.appendChild(ph);
    } else {
      pendingRenders++;
      const obs = new MutationObserver(() => {
        if (cell.querySelector('img.page-img, canvas')) {
          obs.disconnect();
          pendingRenders = Math.max(0, pendingRenders - 1);
          if (pendingRenders === 0) {
            window.asmRendering = false;
            const btn = document.getElementById('btn-print');
            if (btn) { btn.disabled = false; btn.textContent = 'Print / Save PDF'; }
          }
        }
      });
      obs.observe(cell, { childList: true, subtree: true });
    }
    renderPdfPageImmediately(cell, pdfPageNum);
    return cell;
  }

  function makeBlankCell() {
    const cell = document.createElement('div');
    cell.className = 'asm-cell';
    return cell;
  }

  function makeSolsCell(spanFull) {
    const cell = document.createElement('div');
    cell.className = 'asm-solutions-cell';
    if (spanFull) cell.style.gridColumn = '1 / -1';
    cell.appendChild(buildSolutionsDiv(group.pages, sectionState, outputPageIdx));
    return cell;
  }

  function makeSolsCellForEntries(entries, className, label) {
    const cell = document.createElement('div');
    cell.className = className;
    if (label) {
      const lbl = document.createElement('div');
      lbl.className   = 'asm-continued-label';
      lbl.textContent = 'continued';
      cell.appendChild(lbl);
    }
    const fakePage = { entries };
    cell.appendChild(buildSolutionsDiv([fakePage], sectionState, outputPageIdx));
    return cell;
  }

  const outputPages = [page];

  if (group.layout === 4) {
    grid.append(makeImgCell(pn[0]), makeImgCell(pn[1]),
                makeImgCell(pn[2]), makeImgCell(pn[3]));
  } else if (group.layout === 3) {
    grid.append(makeImgCell(pn[0]), makeImgCell(pn[1]),
                makeImgCell(pn[2]), makeSolsCell(false));
  } else if (group.layout === 2) {
    grid.append(makeImgCell(pn[0]), makeImgCell(pn[1]),
                makeSolsCell(true));
  } else {
    // 1-up: image TL, solutions TR + full bottom row; continuation pages if needed
    grid.className = 'asm-grid asm-layout-1';

    const allEntries = group.pages.flatMap(pg => pg.entries);
    const { trEntries, bottomEntries, overflow } = splitForOneUp(allEntries);

    grid.append(
      makeImgCell(pn[0]),
      makeSolsCellForEntries(trEntries,     'asm-solutions-cell asm-solutions-tr',     false),
      makeSolsCellForEntries(bottomEntries, 'asm-solutions-cell asm-solutions-bottom', false),
    );

    // Continuation pages for entries beyond 1-up capacity
    for (let ci = 0; ci < overflow.length; ci++) {
      const contPage = document.createElement('div');
      contPage.className = 'asm-page';
      contPage.appendChild(header.cloneNode(true));
      const contGrid = document.createElement('div');
      contGrid.className = 'asm-grid asm-layout-1';
      contGrid.append(
        makeBlankCell(),
        makeBlankCell(),
        makeSolsCellForEntries(overflow[ci], 'asm-solutions-cell asm-solutions-bottom', true),
      );
      contPage.appendChild(contGrid);
      renderMath(contGrid);
      outputPages.push(contPage);
    }
  }

  renderMath(grid);

  return outputPages;
}

// ── Main render ───────────────────────────────────────────────────────────

function renderAll() {
  if (!parsedLessons || parsedLessons.length === 0) {
    console.warn('[Assembler] renderAll: nothing to render');
    return;
  }

  // Reset render tracking
  pendingRenders = 0;
  window.asmRendering = false;
  const printBtn = document.getElementById('btn-print');
  if (printBtn && pdfLoaded) {
    printBtn.disabled = true;
    printBtn.textContent = 'Rendering…';
  }

  const canvas = document.getElementById('canvas');
  Array.from(canvas.children).forEach(el => {
    if (el.id !== 'mapping-panel') el.remove();
  });

  let totalPages = 0;

  for (const lesson of parsedLessons) {
    if (lesson.pages.length === 0) continue;

    // Each lesson always starts its own fresh set of output pages.
    // groupPages is called with ONLY this lesson's pages — no cross-lesson mixing.
    const brk = document.createElement('div');
    brk.className   = 'asm-lesson-break';
    brk.textContent = 'Lesson ' + lesson.num;
    canvas.appendChild(brk);

    const groups = groupPages(lesson.pages);

    const sectionState = { lastTitle: null, lastOutputPageIdx: -1 };
    let outputPageIdx = 0;
    groups.forEach(g => {
      const pages = buildOutputPage(lesson, g, sectionState, outputPageIdx++);
      pages.forEach(p => canvas.appendChild(p));
      totalPages += pages.length;
    });
  }

  // If PDF not loaded or all renders completed synchronously, mark done
  if (pendingRenders === 0) {
    window.asmRendering = false;
    if (printBtn) { printBtn.disabled = false; printBtn.textContent = 'Print / Save PDF'; }
  } else {
    window.asmRendering = true;
  }
}

// ── Init ──────────────────────────────────────────────────────────────────

function init() {
  initPdfRenderer();

  document.getElementById('btn-load-doc').addEventListener('click', handleDocUrl);
  document.getElementById('doc-url-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') handleDocUrl();
  });

  document.getElementById('btn-load-text').addEventListener('click', () =>
    document.getElementById('file-text').click()
  );
  document.getElementById('file-text').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) handleTextFile(f);
    e.target.value = '';
  });

  document.getElementById('btn-load-pdf').addEventListener('click', () =>
    document.getElementById('file-pdf').click()
  );
  document.getElementById('file-pdf').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) handlePdfFile(f);
    e.target.value = '';
  });

  document.getElementById('btn-print').addEventListener('click', async () => {
    const btn = document.getElementById('btn-print');

    // Wait for rendering to finish if still in progress
    if (window.asmRendering) {
      setStatus('Still rendering pages, please wait…');
      await new Promise(resolve => {
        const poll = setInterval(() => {
          if (!window.asmRendering) { clearInterval(poll); resolve(); }
        }, 500);
      });
      setStatus('');
    }

    btn.textContent = 'Preparing…';
    btn.disabled = true;

    // Convert any canvas elements to static images for printing
    const canvases = document.querySelectorAll('.asm-page canvas');
    const replacements = [];
    for (const canvas of canvases) {
      const dataURL = canvas.toDataURL('image/png');
      const img = document.createElement('img');
      img.src = dataURL;
      const rect = canvas.getBoundingClientRect();
      img.style.width  = rect.width  + 'px';
      img.style.height = rect.height + 'px';
      img.style.display = 'block';
      img.style.border       = canvas.style.border       || '';
      img.style.borderRadius = canvas.style.borderRadius || '';
      replacements.push({ canvas, img, parent: canvas.parentNode });
      canvas.parentNode.replaceChild(img, canvas);
    }

    await new Promise(resolve => setTimeout(resolve, 100));
    window.print();

    // Restore canvases after print dialog closes
    await new Promise(resolve => setTimeout(resolve, 500));
    for (const { canvas, img, parent } of replacements) {
      parent.replaceChild(canvas, img);
    }

    btn.textContent = 'Print / Save PDF';
    btn.disabled = false;
  });

  document.getElementById('unit-title-input')?.addEventListener('input', () => {
    const val = (document.getElementById('unit-title-input').value || '').trim();
    document.querySelectorAll('.asm-header-grade').forEach(el => {
      el.textContent = buildGradeUnitLabel(val);
    });
  });
}

init();
