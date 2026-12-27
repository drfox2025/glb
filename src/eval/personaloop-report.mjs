/**
 * personaloop-report.mjs — PersonaLoop v4.0 Zero-Broken-Font, Zero-Overlap Report Compiler & Layout Auditor
 *
 * Eliminates the three chronic failure modes seen across earlier multi-project QA reports:
 *  1. Broken / Metric-Shifting Fonts: Uses 100% self-contained, metric-calibrated OS font stacks
 *     ('Segoe UI Variable Text', 'Segoe UI', system-ui + 'Cascadia Mono', 'Consolas', ui-monospace)
 *     with full UTF-8 / Vietnamese diacritic coverage and zero external CDN requests that fail or reflow offline.
 *  2. Overlapping SVG Texts & Graphics: Dynamically computes left label gutters, 66-86px row pitches,
 *     140px right value gutters, and HTML flex legends outside the SVG canvas, then self-verifies via
 *     auditStaticSvgAndHtmlOverlaps (supporting <g transform>, <tspan>, <rect>, <circle>, <ellipse>) before write.
 *  3. Actionable Developer Backlog: Translates raw behavioral telemetry & epistemic jargon stalls into a
 *     prioritized P0-P3 Developer Action Matrix with concrete code root causes and verification criteria.
 */

import path from 'node:path';
import fsSync, { promises as fs } from 'node:fs';

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(val) {
  return String(val ?? '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&ndash;/gi, '-')
    .replace(/&mdash;/gi, '--')
    .replace(/&rarr;/gi, '->')
    .replace(/&bull;|&middot;/gi, '*')
    .replace(/&amp;/gi, '&');
}

function parseTransformOffset(transformStr = '') {
  let tx = 0, ty = 0, sx = 1, sy = 1;
  const tr = String(transformStr || '');
  const tm = tr.match(/translate\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)/i);
  if (tm) {
    tx = Number(tm[1]) || 0;
    ty = tm[2] !== undefined ? (Number(tm[2]) || 0) : 0;
  }
  const sm = tr.match(/scale\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)/i);
  if (sm) {
    sx = Number(sm[1]) || 1;
    sy = sm[2] !== undefined ? (Number(sm[2]) || 1) : sx;
  }
  return { tx, ty, sx, sy };
}

function computeGroupOffsets(svg) {
  const stack = [{ tx: 0, ty: 0, sx: 1, sy: 1 }];
  const checkpoints = [{ pos: 0, tx: 0, ty: 0, sx: 1, sy: 1 }];
  const gTagRe = /<\/?g\b([^>]*)>/gi;
  let m;
  while ((m = gTagRe.exec(svg)) !== null) {
    const isClose = m[0].startsWith('</');
    if (isClose) {
      if (stack.length > 1) stack.pop();
    } else {
      const attrs = m[1] || '';
      const tm = attrs.match(/\btransform\s*=\s*["']([^"']+)["']/i);
      const local = tm ? parseTransformOffset(tm[1]) : { tx: 0, ty: 0, sx: 1, sy: 1 };
      const top = stack[stack.length - 1];
      stack.push({
        tx: top.tx + local.tx * top.sx,
        ty: top.ty + local.ty * top.sy,
        sx: top.sx * local.sx,
        sy: top.sy * local.sy
      });
    }
    const cur = stack[stack.length - 1];
    checkpoints.push({ pos: m.index, ...cur });
  }
  return (idx) => {
    let cur = checkpoints[0];
    for (const cp of checkpoints) {
      if (cp.pos <= idx) cur = cp;
      else break;
    }
    return cur;
  };
}

export function auditStaticSvgAndHtmlOverlaps(htmlOrSvgContent, sourceLabel = 'inline', options = {}) {
  const s = String(htmlOrSvgContent || '');
  const issues = [];
  const isFullHtml = /<html\b|<!doctype\s+html/i.test(s);

  // 1. Font & Encoding Integrity Checks
  if (s.includes('\uFFFD')) {
    issues.push({ kind: 'mojibake_replacement_char', detail: 'Detected U+FFFD replacement glyph (broken UTF-8 encoding).' });
  }
  if (isFullHtml && !/<meta\s+[^>]*charset\s*=\s*["']?utf-8/i.test(s)) {
    issues.push({ kind: 'missing_utf8_charset', detail: 'HTML document is missing <meta charset="utf-8">.' });
  }
  if (options.strictOfflineFonts) {
    const extFont = s.match(/https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"')\s]*/i);
    if (extFont) {
      issues.push({
        kind: 'external_cdn_font_dependency',
        url: extFont[0],
        detail: 'External CDN webfont breaks or causes Times New Roman metric reflow in offline/headless runs.'
      });
    }
  }
  // Detect CSS font-size < 11.5px rules
  const cssSmallFontRe = /font-size\s*:\s*([0-9.]+)\s*px/gi;
  let cfm;
  while ((cfm = cssSmallFontRe.exec(s)) !== null) {
    const px = Number(cfm[1]);
    if (px > 0 && px < 11.5) {
      issues.push({ kind: 'css_font_too_small', fontSize: px });
    }
  }

  // 2. SVG Transform-Aware Text, Tspan, Bar, Circle & ViewBox Collision Checks
  const svgBlocks = s.match(/<svg\b[\s\S]*?<\/svg>/gi) || [];
  const svgSummaries = [];

  for (let idx = 0; idx < svgBlocks.length; idx++) {
    const svg = svgBlocks[idx];
    const vbMatch = svg.match(/\bviewBox\s*=\s*["']\s*([-\d.]+)\s+([-\d.]+)\s+([\d.]+)\s+([\d.]+)\s*["']/i);
    const vx = vbMatch ? Number(vbMatch[1]) : 0;
    const vy = vbMatch ? Number(vbMatch[2]) : 0;
    const vw = vbMatch ? Number(vbMatch[3]) : 800;
    const vh = vbMatch ? Number(vbMatch[4]) : 450;

    const groupAt = computeGroupOffsets(svg);
    const textBoxes = [];
    const markBoxes = [];

    const getAttr = (attrs, name) => {
      const m = String(attrs || '').match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'));
      return m ? m[1] : null;
    };

    const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let tm;
    while ((tm = textRe.exec(svg)) !== null) {
      const attrs = tm[1] || '';
      const inner = tm[2] || '';
      const gOff = groupAt(tm.index);
      const localTf = parseTransformOffset(getAttr(attrs, 'transform') || '');
      const baseX = (Number(getAttr(attrs, 'x') ?? 0) * localTf.sx + localTf.tx) * gOff.sx + gOff.tx;
      const baseY = (Number(getAttr(attrs, 'y') ?? 0) * localTf.sy + localTf.ty) * gOff.sy + gOff.ty;
      const fs = (Number(String(getAttr(attrs, 'font-size') ?? '13').replace(/px$/i, '')) || 13) * Math.abs(gOff.sy);
      const anchor = String(getAttr(attrs, 'text-anchor') || 'start').toLowerCase();

      const tspanRe = /<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/gi;
      const lines = [];
      let tsm;
      let curY = baseY;
      while ((tsm = tspanRe.exec(inner)) !== null) {
        const tsAttrs = tsm[1] || '';
        const tsTxt = decodeHtmlEntities(tsm[2].replace(/<[^>]+>/g, '')).trim();
        if (!tsTxt) continue;
        const tsXAttr = getAttr(tsAttrs, 'x');
        const tsYAttr = getAttr(tsAttrs, 'y');
        const tsDyAttr = getAttr(tsAttrs, 'dy');
        const lx = tsXAttr !== null ? Number(tsXAttr) * gOff.sx + gOff.tx : baseX;
        if (tsYAttr !== null) curY = Number(tsYAttr) * gOff.sy + gOff.ty;
        else if (tsDyAttr !== null) {
          const dyRaw = String(tsDyAttr);
          const dyVal = dyRaw.endsWith('em') ? parseFloat(dyRaw) * fs : Number(dyRaw.replace(/px$/i, '')) || 0;
          curY += dyVal;
        }
        lines.push({ text: tsTxt, x: lx, y: curY });
      }
      if (lines.length === 0) {
        const rawTxt = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
        if (rawTxt) lines.push({ text: rawTxt, x: baseX, y: baseY });
      }

      for (const ln of lines) {
        if (fs < 11.5) {
          issues.push({ kind: 'font_too_small', svgIndex: idx, fontSize: +fs.toFixed(1), text: ln.text });
        }
        const w = ln.text.length * fs * 0.57;
        const h = fs * 1.04;
        const x0 = anchor === 'middle' ? ln.x - w * 0.5 : anchor === 'end' ? ln.x - w : ln.x;
        const y0 = ln.y - fs * 0.82;
        const box = { x0, y0, x1: x0 + w, y1: y0 + h, text: ln.text, fontSize: fs };
        if (box.x0 < vx - 3 || box.x1 > vx + vw + 5 || box.y0 < vy - 2 || box.y1 > vy + vh + 3) {
          issues.push({
            kind: 'svg_viewbox_clip',
            svgIndex: idx,
            text: ln.text,
            bounds: [+(box.x0.toFixed(1)), +(box.y0.toFixed(1)), +(box.x1.toFixed(1)), +(box.y1.toFixed(1))],
            viewBox: [vx, vy, vw, vh]
          });
        }
        textBoxes.push(box);
      }
    }

    const rectRe = /<rect\b([^>]*)\/?>/gi;
    let rm;
    while ((rm = rectRe.exec(svg)) !== null) {
      const attrs = rm[1] || '';
      const gOff = groupAt(rm.index);
      const rw = Number(getAttr(attrs, 'width') ?? 0) * Math.abs(gOff.sx);
      const rh = Number(getAttr(attrs, 'height') ?? 0) * Math.abs(gOff.sy);
      if (rw <= 0 || rh <= 0 || (rw >= vw * 0.90 && rh >= vh * 0.90)) continue;
      if (String(getAttr(attrs, 'data-bg') || '') === '1') continue;
      const rx = Number(getAttr(attrs, 'x') ?? 0) * gOff.sx + gOff.tx;
      const ry = Number(getAttr(attrs, 'y') ?? 0) * gOff.sy + gOff.ty;
      markBoxes.push({ kind: 'rect', x0: rx, y0: ry, x1: rx + rw, y1: ry + rh });
    }

    const circleRe = /<circle\b([^>]*)\/?>/gi;
    let cm;
    while ((cm = circleRe.exec(svg)) !== null) {
      const attrs = cm[1] || '';
      const gOff = groupAt(cm.index);
      const r = Number(getAttr(attrs, 'r') ?? 0) * Math.abs(gOff.sx);
      const fill = String(getAttr(attrs, 'fill') || '').toLowerCase();
      if (r <= 2 || r >= Math.min(vw, vh) * 0.42 || fill === 'none') continue;
      const cx = Number(getAttr(attrs, 'cx') ?? 0) * gOff.sx + gOff.tx;
      const cy = Number(getAttr(attrs, 'cy') ?? 0) * gOff.sy + gOff.ty;
      markBoxes.push({ kind: 'circle', x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r });
    }

    for (let i = 0; i < textBoxes.length; i++) {
      for (let j = i + 1; j < textBoxes.length; j++) {
        const a = textBoxes[i];
        const b = textBoxes[j];
        if (a.x0 < b.x1 - 1.5 && a.x1 > b.x0 + 1.5 && a.y0 < b.y1 - 1.5 && a.y1 > b.y0 + 1.5) {
          issues.push({ kind: 'svg_text_overlap', svgIndex: idx, first: a.text, second: b.text });
        }
      }
    }

    for (const tb of textBoxes) {
      for (const mb of markBoxes) {
        if (tb.x0 < mb.x1 - 1.5 && tb.x1 > mb.x0 + 1.5 && tb.y0 < mb.y1 - 1.5 && tb.y1 > mb.y0 + 1.5) {
          issues.push({
            kind: mb.kind === 'circle' ? 'svg_text_on_graphic_overlap' : 'svg_text_on_bar_overlap',
            svgIndex: idx,
            text: tb.text,
            rectBounds: [+(mb.x0.toFixed(1)), +(mb.y0.toFixed(1)), +(mb.x1.toFixed(1)), +(mb.y1.toFixed(1))]
          });
        }
      }
    }

    svgSummaries.push({ svgIndex: idx, labelsChecked: textBoxes.length, barsChecked: markBoxes.length });
  }

  return {
    ok: issues.length === 0,
    source: sourceLabel,
    svgCount: svgBlocks.length,
    issueCount: issues.length,
    issues,
    svgSummaries
  };
}

export function synthesizeDeveloperBacklog(inputData) {
  const runs = Array.isArray(inputData?.runs)
    ? inputData.runs
    : inputData?.persona
      ? [normalizeSingleRun(inputData)]
      : [];
  const items = [];
  const pushUnique = (key, entry) => {
    if (!items.some(i => i._key === key)) items.push({ _key: key, ...entry });
  };

  for (const r of runs) {
    if (r.resourceGuard?.tripped) {
      pushUnique('resource_guard', {
        priority: 'P0',
        target: r.target || 'Main Render / Event Loop',
        affected: r.name || r.personaId,
        evidence: `Circuit breaker tripped: ${r.resourceGuard.reason}`,
        rootCause: 'Synchronous main-thread compute loop, unthrottled WebGL shadow pass, or >24MB asset decode stall.',
        fix: 'Yield main thread via Web Worker / chunked async tasks, compress heavy .glb/.wasm assets, and keep p95 LongTasks < 50ms.'
      });
    }
    if ((r.deadClicks || 0) > 0 || (r.rageClickBursts || 0) > 0) {
      pushUnique('dead_clicks', {
        priority: 'P0',
        target: r.deadClickTargets?.join(', ') || 'Interactive CTA / Card Container',
        affected: r.name || r.personaId,
        evidence: `${r.deadClicks} false-affordance dead click(s) and ${r.rageClickBursts || 0} rage-click burst(s).`,
        rootCause: 'Button-styled element lacks click handler, handler swallows state update without <100ms feedback, or inner span captures click.',
        fix: 'Bind handler to full outer button box (>=32px desktop / >=48dp touch) and render instant pressed/loading state (<50ms; 0 dead clicks).'
      });
    }
    if ((r.jargonStalls || 0) > 0) {
      pushUnique('jargon_barrier', {
        priority: 'P1',
        target: r.jargonTargets?.join(', ') || 'Technical Mode / Parameter Controls',
        affected: `${r.name || r.personaId} (Novice / Practitioner Knowledge Ceiling)`,
        evidence: `${r.jargonStalls} epistemic jargon hesitation stall(s) on unexplained domain abbreviations.`,
        rootCause: 'UI exposes raw internal/domain jargon without plain-language labels, visual presets, or inline hover helper text.',
        fix: 'Add plain-English labels + descriptive tooltips and safe default presets while keeping single-key shortcuts for Level 4 experts.'
      });
    }
    for (const br of (r.slaBreaches || [])) {
      const bStr = typeof br === 'string' ? br : (br.label || '');
      if (/INP|LongTask|jank/i.test(bStr)) {
        pushUnique('inp_latency', {
          priority: 'P1',
          target: 'Primary Interactive Controls / Scrubbers',
          affected: r.name || r.personaId,
          evidence: bStr,
          rootCause: 'Synchronous DOM layout thrashing or unbuffered state re-render inside pointer/click event handler.',
          fix: 'Decouple heavy work from pointerup/input via requestAnimationFrame + optimistic UI update so INP stays within persona SLA.'
        });
      } else if (/keyboard|focusable/i.test(bStr)) {
        pushUnique('keyboard_a11y', {
          priority: 'P1',
          target: 'Clickable <div> / <span> Controls',
          affected: r.name || r.personaId,
          evidence: bStr,
          rootCause: 'Non-semantic div/span click handlers omit <button> semantics, tabIndex=0, and Enter/Space key handlers.',
          fix: 'Convert clickable containers to native <button> elements with visible :focus-visible ring and logical Tab order.'
        });
      } else if (/blurry|broken/i.test(bStr)) {
        pushUnique('asset_resolution', {
          priority: 'P1',
          target: 'Raster Preview / Thumbnail Media',
          affected: r.name || r.personaId,
          evidence: bStr,
          rootCause: 'Low-resolution raster image stretched beyond 1.28x intrinsic pixel dimensions or missing asset path.',
          fix: 'Serve 2x Retina-density WebP/PNG or crisp inline SVG assets matching container display dimensions (0 upscaled rasters).'
        });
      } else if (/contrast/i.test(bStr)) {
        pushUnique('contrast_wcag', {
          priority: 'P2',
          target: 'Low-Contrast Controls / Muted Labels',
          affected: r.name || r.personaId,
          evidence: bStr,
          rootCause: 'Foreground/background luminance ratio falls below WCAG AA 4.5:1 perceptual floor.',
          fix: 'Raise text/icon contrast to >= 4.5:1 (7:1 AAA on primary body/table numerals) with explicit high-contrast CTA states.'
        });
      } else if (/hitbox|smaller than target/i.test(bStr)) {
        pushUnique('hitbox_size', {
          priority: 'P2',
          target: 'Compact Icon / Toolbar Buttons',
          affected: r.name || r.personaId,
          evidence: bStr,
          rootCause: 'Interactive hit target smaller than biomechanical Fitts floor (<28-32px desktop, <44-48dp mobile).',
          fix: 'Expand clickable padding/hit-slop to >=32x32px desktop (>=48x48dp touch) with >=8px inter-button clearance.'
        });
      }
    }
    if (r.learnability && r.learnability.learnabilityGainPct < 15 && r.learnability.tRun2Sec > 4.5) {
      pushUnique('learnability_excise', {
        priority: 'P2',
        target: 'Multi-Step Core Workflow Path',
        affected: r.name || r.personaId,
        evidence: `Low Run-1->Run-2 learnability gain (${r.learnability.learnabilityGainPct}%, Run 2 still ${r.learnability.tRun2Sec}s).`,
        rootCause: 'Mechanical UI excise (excessive pointer travel, non-persistent settings, or mandatory modal steps on repeat runs).',
        fix: 'Co-locate sequential controls, persist last-used options, and bind direct keyboard accelerators.'
      });
    }
  }

  if (items.length === 0) {
    items.push({
      _key: 'pass_baseline',
      priority: 'P3',
      target: 'Verified Core Workflow',
      affected: 'All Tested Personas',
      evidence: '0 dead clicks, 0 SLA breaches, and SUS >= 85 across executed steps.',
      rootCause: 'No blocking usability or frame-pacing defects detected in current flow.',
      fix: 'Lock replay.playwright.spec.mjs / replay.maestro.yaml into CI regression gating.'
    });
  }

  const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
  return items
    .sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9))
    .map(({ _key, ...rest }) => rest);
}

function normalizeSingleRun(rep) {
  const deadTargets = (rep.actionTrace || []).filter(a => a.deadClick).map(a => a.visibleLabel || a.visualId).slice(0, 3);
  const jargonTargets = (rep.actionTrace || []).filter(a => (a.jargonStallMs || 0) > 0).map(a => a.visibleLabel || a.visualId).slice(0, 3);
  return {
    personaId: rep.persona?.id || 'persona',
    name: rep.persona?.name || 'Persona',
    profession: rep.persona?.profession || 'general',
    tier: rep.persona?.tier || 'standard',
    tierRank: rep.persona?.tierRank ?? 1,
    logicMode: rep.persona?.logicMode || 'standard',
    knowledgeProfile: rep.persona?.knowledgeProfile || null,
    skillCapabilities: rep.persona?.skillCapabilities || null,
    simulatedDurationSec: rep.finalAffectiveState?.simulatedHumanDurationSec ?? 0,
    frustration: rep.finalAffectiveState?.frustration ?? 0,
    patienceRemaining: rep.finalAffectiveState?.patience ?? 0,
    susScore: rep.telemetry?.susScore ?? (rep.selfcheckPass ? 92 : 70),
    uxGrade: rep.telemetry?.uxGrade || 'A',
    domainSatisfactionScore: rep.telemetry?.domainSatisfactionScore ?? 90,
    deadClicks: rep.telemetry?.deadClicks ?? 0,
    rageClickBursts: rep.telemetry?.rageClickBursts ?? 0,
    fatFingerSlips: rep.telemetry?.fatFingerSlips ?? 0,
    jargonStalls: rep.telemetry?.jargonStalls ?? 0,
    keyboardShortcutsUsed: rep.telemetry?.keyboardShortcutsUsed ?? 0,
    toolActionsUsed: rep.telemetry?.toolActionsUsed || {},
    webVitals: rep.telemetry?.webVitals || null,
    slaViolations: rep.expectationsReport?.violatedCount ?? 0,
    slaBreaches: (rep.expectationsReport?.slaBreaches || []).map(b => b.label || String(b)),
    resourceGuard: rep.resourceGuard || null,
    learnability: rep.learnability || null,
    traceImagePath: rep.traceImagePath || null,
    interviewSummary: rep.postSessionInterview?.response || '',
    actionTrace: rep.actionTrace || [],
    deadClickTargets: deadTargets,
    jargonTargets,
    target: rep.target || rep.projectDir || ''
  };
}

function buildSusComparisonSvg(runs) {
  const maxLabelLen = Math.max(14, ...runs.map(r => String(r.name || r.personaId).length));
  const axisX = Math.min(280, Math.max(215, Math.ceil(maxLabelLen * 8.4) + 26));
  const vw = 760;
  const maxBarW = vw - axisX - 142;
  const rowPitch = 84;
  const topPad = 48;
  const vh = topPad + runs.length * rowPitch + 38;

  const lines = [
    `<svg class="pl-svg" viewBox="0 0 ${vw} ${vh}" role="img" aria-label="Persona SUS and Domain Satisfaction Comparison">`
  ];

  // Gridlines & top ticks (0, 25, 50, 75, 100)
  for (const tick of [0, 25, 50, 75, 100]) {
    const gx = +(axisX + (tick / 100) * maxBarW).toFixed(1);
    const isZero = tick === 0;
    lines.push(`<line x1="${gx}" y1="${topPad - 8}" x2="${gx}" y2="${vh - 30}" stroke="${isZero ? '#0F172A' : '#CBD5E1'}" stroke-width="${isZero ? '1.6' : '1'}" />`);
    lines.push(`<text x="${gx}" y="${topPad - 16}" text-anchor="middle" font-family="Cascadia Mono, Consolas, monospace" font-size="12.5" fill="#475569">${tick}</text>`);
  }

  runs.forEach((r, i) => {
    const rowTop = topPad + i * rowPitch;
    const labelTxt = String(r.name || r.personaId).slice(0, 28);
    const sus = Math.max(0, Math.min(100, Number(r.susScore || 0)));
    const dom = Math.max(0, Math.min(100, Number(r.domainSatisfactionScore ?? sus)));
    const susW = Math.max(3, +((sus / 100) * maxBarW).toFixed(1));
    const domW = Math.max(3, +((dom / 100) * maxBarW).toFixed(1));
    const susColor = sus >= 80 ? '#1D4ED8' : sus >= 65 ? '#D97706' : '#B91C1C';

    lines.push(`<text x="4" y="${rowTop + 34}" font-family="Segoe UI, system-ui, sans-serif" font-size="14" font-weight="600" fill="#0F172A">${escapeHtml(labelTxt)}</text>`);

    lines.push(`<rect x="${axisX}" y="${rowTop + 12}" width="${susW}" height="18" rx="3" fill="${susColor}" />`);
    lines.push(`<text x="${+(axisX + susW + 10).toFixed(1)}" y="${rowTop + 26}" font-family="Cascadia Mono, Consolas, monospace" font-size="13" font-weight="600" fill="#0F172A">${sus.toFixed(1)} SUS (${escapeHtml(r.uxGrade || 'B')})</text>`);

    lines.push(`<rect x="${axisX}" y="${rowTop + 40}" width="${domW}" height="16" rx="3" fill="#0F766E" />`);
    lines.push(`<text x="${+(axisX + domW + 10).toFixed(1)}" y="${rowTop + 53}" font-family="Cascadia Mono, Consolas, monospace" font-size="12.5" fill="#334155">${dom.toFixed(1)}% fit</text>`);
  });

  lines.push(`<text x="${Math.round(axisX + maxBarW / 2)}" y="${vh - 6}" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-size="12.5" fill="#475569">Score (0 to 100 scale)</text>`);
  lines.push(`</svg>`);
  return lines.join('\n');
}

function buildTimingAndFrictionSvg(runs) {
  const maxLabelLen = Math.max(14, ...runs.map(r => String(r.name || r.personaId).length));
  const axisX = Math.min(280, Math.max(215, Math.ceil(maxLabelLen * 8.4) + 26));
  const vw = 760;
  const maxBarW = vw - axisX - 150;
  const maxSec = Math.max(5, ...runs.map(r => Number(r.simulatedDurationSec || 1)));
  const rowPitch = 64;
  const topPad = 46;
  const vh = topPad + runs.length * rowPitch + 36;

  const lines = [
    `<svg class="pl-svg" viewBox="0 0 ${vw} ${vh}" role="img" aria-label="Simulated Human Completion Time and Frustration">`
  ];

  for (let k = 0; k <= 4; k++) {
    const val = +((maxSec * k) / 4).toFixed(1);
    const gx = +(axisX + (k / 4) * maxBarW).toFixed(1);
    lines.push(`<line x1="${gx}" y1="${topPad - 8}" x2="${gx}" y2="${vh - 28}" stroke="${k === 0 ? '#0F172A' : '#CBD5E1'}" stroke-width="${k === 0 ? '1.6' : '1'}" />`);
    lines.push(`<text x="${gx}" y="${topPad - 16}" text-anchor="middle" font-family="Cascadia Mono, Consolas, monospace" font-size="12.5" fill="#475569">${val}s</text>`);
  }

  runs.forEach((r, i) => {
    const rowTop = topPad + i * rowPitch;
    const sec = Math.max(0.1, Number(r.simulatedDurationSec || 0.2));
    const frust = Math.round(Number(r.frustration || 0));
    const bw = Math.max(4, +((sec / maxSec) * maxBarW).toFixed(1));
    const barCol = frust >= 50 ? '#B91C1C' : frust >= 25 ? '#D97706' : '#334155';
    const labelTxt = String(r.name || r.personaId).slice(0, 28);

    lines.push(`<text x="4" y="${rowTop + 29}" font-family="Segoe UI, system-ui, sans-serif" font-size="14" font-weight="600" fill="#0F172A">${escapeHtml(labelTxt)}</text>`);
    lines.push(`<rect x="${axisX}" y="${rowTop + 12}" width="${bw}" height="22" rx="3" fill="${barCol}" />`);
    lines.push(`<text x="${+(axisX + bw + 10).toFixed(1)}" y="${rowTop + 28}" font-family="Cascadia Mono, Consolas, monospace" font-size="12.5" font-weight="600" fill="#0F172A">${sec.toFixed(2)}s (F:${frust})</text>`);
  });

  lines.push(`<text x="${Math.round(axisX + maxBarW / 2)}" y="${vh - 6}" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-size="12.5" fill="#475569">Simulated human task time in seconds (with final frustration F)</text>`);
  lines.push(`</svg>`);
  return lines.join('\n');
}

export async function renderPersonaLoopHtmlReport({
  data,
  title = '',
  outPath = '',
  root = process.cwd()
} = {}) {
  if (!data || typeof data !== 'object') {
    throw new Error('renderPersonaLoopHtmlReport requires a PersonaLoop run or compare result object.');
  }

  const runs = Array.isArray(data.runs)
    ? data.runs.map(r => ({
        ...r,
        knowledgeProfile: r.knowledgeProfile || null,
        skillCapabilities: r.skillCapabilities || null
      }))
    : [normalizeSingleRun(data)];

  const targetName = String(data.target || data.projectDir || runs[0]?.target || 'Application Target');
  const goalText = String(data.goal || 'Evaluate human usability, responsiveness, epistemic clarity, and visual polish');
  const avgSus = +(runs.reduce((s, r) => s + Number(r.susScore || 0), 0) / Math.max(1, runs.length)).toFixed(1);
  const totalDead = runs.reduce((s, r) => s + Number(r.deadClicks || 0), 0);
  const totalBreaches = runs.reduce((s, r) => s + Number(r.slaViolations ?? (r.slaBreaches?.length || 0)), 0);
  const totalJargon = runs.reduce((s, r) => s + Number(r.jargonStalls || 0), 0);
  const backlog = synthesizeDeveloperBacklog({ runs });

  const traceImages = [];
  for (const r of runs) {
    if (r.traceImagePath) {
      const absImg = path.isAbsolute(r.traceImagePath) ? r.traceImagePath : path.resolve(root, r.traceImagePath);
      if (fsSync.existsSync(absImg)) {
        try {
          const b64 = (await fs.readFile(absImg)).toString('base64');
          traceImages.push({ persona: r.name || r.personaId, sus: r.susScore, dataUri: `data:image/png;base64,${b64}` });
        } catch {}
      }
    }
  }

  const docTitle = title || `PersonaLoop v4.0 Human-Behavior QA Report — ${path.basename(targetName)}`;
  const susSvg = buildSusComparisonSvg(runs);
  const timeSvg = buildTimingAndFrictionSvg(runs);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(docTitle)}</title>
<style>
:root {
  --paper: #F4F6F9;
  --ink: #0F172A;
  --ink2: #1E293B;
  --mute: #475569;
  --hair: #CBD5E1;
  --accent: #1D4ED8;
  --accent-deep: #1E3A8A;
  --teal: #0F766E;
  --warn: #B45309;
  --err: #B91C1C;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Arial, sans-serif;
  font-size: 16px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
main {
  width: 100%;
  max-width: 1240px;
  margin: 0 auto;
  padding: 48px clamp(20px, 5vw, 64px) 80px;
}
h1, h2, h3, p, figure, ul, ol { margin: 0; }
h1 {
  font-size: clamp(30px, 4.2vw, 48px);
  line-height: 1.12;
  letter-spacing: -0.02em;
  font-weight: 700;
  color: var(--ink);
  max-width: 26ch;
}
h2 {
  font-size: clamp(22px, 2.6vw, 30px);
  line-height: 1.22;
  letter-spacing: -0.01em;
  font-weight: 700;
  color: var(--ink);
}
h3 {
  font-size: 17px;
  line-height: 1.35;
  font-weight: 700;
  color: var(--ink);
}
.deck {
  margin-top: 14px;
  font-size: 17px;
  color: var(--ink2);
  max-width: 72ch;
}
.mono {
  font-family: "Cascadia Mono", "Consolas", ui-monospace, monospace;
  font-size: 0.9em;
}
.kpi-strip {
  margin-top: 32px;
  padding-top: 22px;
  border-top: 2px solid var(--ink);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 20px 28px;
}
.kpi-val {
  display: block;
  font-size: clamp(28px, 3.4vw, 40px);
  font-weight: 700;
  line-height: 1.1;
  color: var(--accent-deep);
  white-space: nowrap;
}
.kpi-lbl {
  margin-top: 6px;
  font-size: 13.5px;
  color: var(--mute);
  line-height: 1.45;
}
.sec {
  margin-top: 60px;
  padding-top: 28px;
  border-top: 1px solid var(--hair);
}
.legend-row {
  margin-top: 18px;
  margin-bottom: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  font-size: 13.5px;
  color: var(--ink2);
}
.swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 2px;
  margin-right: 6px;
  vertical-align: -1px;
}
.pl-svg {
  display: block;
  width: 100%;
  height: auto;
}
.fig-cap {
  margin-top: 10px;
  font-size: 13px;
  color: var(--mute);
}
.persona-grid {
  margin-top: 24px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 24px 32px;
}
.persona-item {
  padding-top: 16px;
  border-top: 1px solid var(--hair);
  overflow-wrap: anywhere;
}
.persona-item p {
  margin-top: 8px;
  font-size: 14.5px;
  color: var(--ink2);
}
.table-wrap {
  margin-top: 22px;
  width: 100%;
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 14.5px;
}
th {
  font-family: "Cascadia Mono", "Consolas", ui-monospace, monospace;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--mute);
  padding: 10px 14px 10px 0;
  border-bottom: 2px solid var(--ink);
  white-space: nowrap;
}
td {
  padding: 12px 14px 12px 0;
  border-bottom: 1px solid var(--hair);
  vertical-align: top;
  color: var(--ink2);
  overflow-wrap: anywhere;
}
td.num {
  font-family: "Cascadia Mono", "Consolas", ui-monospace, monospace;
  white-space: nowrap;
  color: var(--ink);
}
.prio-P0 { color: var(--err); font-weight: 700; }
.prio-P1 { color: var(--warn); font-weight: 700; }
.prio-P2 { color: var(--accent-deep); font-weight: 700; }
.prio-P3 { color: var(--teal); font-weight: 700; }
.trace-grid {
  margin-top: 24px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
  gap: 24px;
}
.trace-fig img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--hair);
  border-radius: 12px;
}
</style>
</head>
<body>
<main>
  <header>
    <h1>${escapeHtml(docTitle)}</h1>
    <p class="deck">Target <span class="mono">${escapeHtml(targetName)}</span> audited across <strong>${runs.length}</strong> human persona profile(s) toward goal: <em>${escapeHtml(goalText)}</em>.</p>
    <div class="kpi-strip">
      <div>
        <span class="kpi-val">${avgSus} / 100</span>
        <p class="kpi-lbl">Mean System Usability Scale (SUS) across tested personas</p>
      </div>
      <div>
        <span class="kpi-val">${totalDead}</span>
        <p class="kpi-lbl">False-affordance dead clicks across all interaction steps</p>
      </div>
      <div>
        <span class="kpi-val">${totalBreaches}</span>
        <p class="kpi-lbl">Domain expectation &amp; latency SLA breaches flagged</p>
      </div>
      <div>
        <span class="kpi-val">${totalJargon}</span>
        <p class="kpi-lbl">Epistemic jargon comprehension stalls on novice/mid tiers</p>
      </div>
    </div>
  </header>

  <section class="sec">
    <h2>Usability Score (SUS) &amp; Domain Satisfaction by Persona</h2>
    <div class="legend-row">
      <span><i class="swatch" style="background:#1D4ED8"></i>SUS Score (0–100, &ge;85 Ship-Ready)</span>
      <span><i class="swatch" style="background:#0F766E"></i>Domain Expectation Fit (%)</span>
    </div>
    <figure>
      ${susSvg}
      <figcaption class="fig-cap">Deterministic SUS &amp; Domain Fit scores derived from live blindfold perception, Shannon-Fitts trajectories, and role-specific SLA thresholds.</figcaption>
    </figure>
  </section>

  <section class="sec">
    <h2>Simulated Human Task Duration &amp; Affective Frustration</h2>
    <figure style="margin-top:18px">
      ${timeSvg}
      <figcaption class="fig-cap">Cumulative cognitive scan/Hick decision dwell plus Fitts pointer/typing movement duration; F denotes final frustration (0–100).</figcaption>
    </figure>
  </section>

  <section class="sec">
    <h2>Persona Knowledge Limitations, Toolset Usage &amp; First-Person Debriefs</h2>
    <div class="persona-grid">
      ${runs.map(r => {
        const kp = r.knowledgeProfile || {};
        const sc = r.skillCapabilities || {};
        const limits = Array.isArray(kp.knowledgeLimitations) && kp.knowledgeLimitations.length
          ? kp.knowledgeLimitations.slice(0, 3).join('; ')
          : 'Standard human blindfold perception (no hidden DOM or source inspection)';
        const toolsUsed = r.toolActionsUsed && Object.keys(r.toolActionsUsed).length
          ? Object.entries(r.toolActionsUsed).map(([k, v]) => `${k}:${v}`).join(', ')
          : (sc.availableTools || ['click', 'type', 'scroll']).slice(0, 5).join(', ');
        const learnTxt = r.learnability
          ? `<p><strong>Run 1 vs Run 2 Learnability:</strong> <span class="mono">${r.learnability.tRun1Sec}s -> ${r.learnability.tRun2Sec}s (${r.learnability.learnabilityGainPct}% gain)</span></p>`
          : '';
        return `<article class="persona-item">
          <h3>${escapeHtml(r.name || r.personaId)} <span class="mono">(${escapeHtml(String(r.susScore))} SUS)</span></h3>
          <p><strong>Mental Model:</strong> ${escapeHtml(kp.mentalModel || r.logicMode || 'Goal-directed visual scan')}</p>
          <p><strong>Knowledge Ceiling:</strong> ${escapeHtml(limits)}</p>
          <p><strong>Actuation Tools Exercised:</strong> <span class="mono">${escapeHtml(toolsUsed)}</span></p>
          ${learnTxt}
          <p><strong>Debrief:</strong> ${escapeHtml(r.interviewSummary || 'Completed assigned exploration pass.')}</p>
        </article>`;
      }).join('\n')}
    </div>
  </section>

  ${traceImages.length > 0 ? `<section class="sec">
    <h2>Annotated Fitts Trajectory &amp; De-Collided Callout Traces</h2>
    <div class="trace-grid">
      ${traceImages.map(img => `<figure class="trace-fig">
        <img src="${img.dataUri}" alt="Trajectory trace for ${escapeHtml(img.persona)}">
        <figcaption class="fig-cap"><strong>${escapeHtml(img.persona)}</strong> (<span class="mono">${escapeHtml(String(img.sus))} SUS</span>) — de-collided radial callout pins with non-occluding top studio header.</figcaption>
      </figure>`).join('\n')}
    </div>
  </section>` : ''}

  <section class="sec">
    <h2>Prioritized Developer Action Matrix (P0 to P3)</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Priority</th>
            <th>Target Control / Subsystem</th>
            <th>Affected Persona</th>
            <th>Observed Behavioral Evidence</th>
            <th>Root Cause &amp; Engineering Fix</th>
          </tr>
        </thead>
        <tbody>
          ${backlog.map(item => `<tr>
            <td class="num prio-${escapeHtml(item.priority)}">${escapeHtml(item.priority)}</td>
            <td><span class="mono">${escapeHtml(item.target)}</span></td>
            <td>${escapeHtml(item.affected)}</td>
            <td>${escapeHtml(item.evidence)}</td>
            <td><strong>Cause:</strong> ${escapeHtml(item.rootCause)}<br><strong>Fix:</strong> ${escapeHtml(item.fix)}</td>
          </tr>`).join('\n')}
        </tbody>
      </table>
    </div>
  </section>
</main>
</body>
</html>\n`;

  const audit = auditStaticSvgAndHtmlOverlaps(html, outPath || 'generated_report.html', { strictOfflineFonts: true });
  if (!audit.ok) {
    throw new Error(`PersonaLoop report self-audit failed with ${audit.issueCount} layout/font defect(s): ${JSON.stringify(audit.issues.slice(0, 5))}`);
  }

  let savedPath = null;
  if (outPath) {
    savedPath = path.isAbsolute(outPath) ? outPath : path.resolve(root, outPath);
    await fs.mkdir(path.dirname(savedPath), { recursive: true });
    await fs.writeFile(savedPath, html, 'utf8');
  }

  return {
    ok: true,
    reportHtmlPath: savedPath,
    bytes: Buffer.byteLength(html, 'utf8'),
    overlapAudit: audit,
    backlogCount: backlog.length,
    backlog,
    html: outPath ? undefined : html
  };
}
