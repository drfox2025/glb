/**
 * bridge-studios.mjs — Modularized Studio Pipelines, MCP Resource Catalog (incl. mcp://api/sdk.d.ts),
 * Media Annotation Persistence, and Peer Media Sync for Computer MCP.
 * Keeps bridge.mjs modular (< 4,300 lines) with strict DOM/URL safety.
 */

import path from 'node:path';
import fsSync, { promises as fs } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { PTC_SDK_DTS } from '../mesh/ptc-sdk-dts.mjs';
import { sanitizeMarkdownRelPath, buildAudioReviewMarkdown, buildAudioFeedbackPrompt } from '../platform/audio-review-studio.mjs';
import { compactTelemetryForReadPayload, getQuickImageTelemetry, renderPrecisionImageView, resolveVisionStateDir, runVisionOperation } from '../eval/vision-engine.mjs';
import { studioAnnotateSig, verifyStudioGallerySig } from '../security/http-guard.mjs';
import { classifyStudioItemKind, discoverWorkspaceStudioItems, buildDocumentReviewMarkdown } from '../mesh/long-task-continuity.mjs';

const vendorGzipCache = new Map();
function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
}

export async function runStudioToolCall(name, args, ctx) {
  const {
    callRoot,
    entry,
    signal,
    jailedPath,
    launchHeadless,
    execHeadless,
    text,
    compressExecObservation,
    approve,
    isClosing,
    hostExecutables,
    recordRecentMedia,
    markMemoryDirty,
    autoindexWorkspace,
    isJevGateEnforced,
    attestSmartDocsDeliverable,
    jevNotaryUrl,
    getTrustedVaultDir,
    jevVaultDir,
    _allowTestJevOrigin,
    recordTouchedForJev
  } = ctx;

  if (name === 'smartdocs_manuscript') {
    for (const k of ['specPath', 'dossierPath', 'filePath', 'libraryPath']) {
      if (args[k] !== undefined) await jailedPath(callRoot, args[k], false);
    }
    for (const k of ['outputDir', 'outputDocx', 'outputPdf']) {
      if (args[k] !== undefined) await jailedPath(callRoot, args[k], true);
    }
    if (args.action === 'smart_pdf') {
      const srcRel = args.filePath || args.outputDocx;
      if (!srcRel) throw Error('smart_pdf requires filePath or outputDocx');
      const dstRel = args.outputPdf || (srcRel.replace(/\.docx$/i, '') + '_smart.pdf');
      const absSrc = await jailedPath(callRoot, srcRel, false);
      const absDst = await jailedPath(callRoot, dstRel, true);
      await fs.mkdir(path.dirname(absDst), { recursive: true });
      const pdfGuruCliPy = String.raw`./workspace\pdf-guru\src\cli.py`;
      const pdfExec = fsSync.existsSync(pdfGuruCliPy)
        ? { executable: 'python', args: ['-c', 'import sys; sys.path.insert(0, r"./workspace"); from src.cli import main; main()', 'convert', absSrc, '-o', absDst, '--smart'] }
        : { executable: 'pdf-guru', args: ['convert', absSrc, '-o', absDst, '--smart'] };
      const pdfOut = await launchHeadless(
        { ...pdfExec, workspace: args.workspace, background: args.background, syncWaitMs: args.syncWaitMs, timeoutMs: args.timeoutMs ?? 120000 },
        { root: callRoot, workspace: entry.workspace, callId: entry.id, tool: name },
        signal
      );
      return {
        ...text(pdfOut.jobId ? pdfOut : { ok: pdfOut.exitCode === 0 && !pdfOut.timedOut, action: 'smart_pdf', sourceDocx: srcRel, outputPdf: dstRel, ...compressExecObservation(pdfOut) }),
        isError: !pdfOut.jobId && (pdfOut.exitCode !== 0 || pdfOut.timedOut)
      };
    }

    let effectiveSpecPath = args.specPath;
    let alreadyApproved = false;
    if (args.specJson !== undefined) {
      let parsedSpec;
      try { parsedSpec = JSON.parse(args.specJson); } catch (e) { throw Error('Invalid specJson: ' + e.message); }
      if (!parsedSpec || typeof parsedSpec !== 'object' || Array.isArray(parsedSpec)) throw Error('specJson must be a JSON object');
      const relDir = (args.outputDir || 'manuscript_pkg').replaceAll('\\', '/');
      const inlineRel = path.posix.join(relDir, 'manuscript_spec_inline.json');
      const absInline = await jailedPath(callRoot, inlineRel, true);
      if (!await approve(`smartdocs_manuscript (${args.action}) with inline ManuscriptSpec -> ${inlineRel}`) || isClosing()) {
        throw Error('Owner denied or bridge shutting down');
      }
      alreadyApproved = true;
      await fs.mkdir(path.dirname(absInline), { recursive: true });
      await fs.writeFile(absInline, JSON.stringify(parsedSpec, null, 2), 'utf8');
      effectiveSpecPath = inlineRel;
    }

    const cliAction = { init_spec: 'init-spec', inspect_fields: 'inspect-fields', figure_build: 'figure-build', figure_audit: 'figure-audit' }[args.action] ?? args.action;
    const useStandalone = fsSync.existsSync(hostExecutables['smartdocs-manuscript']);
    const execAlias = useStandalone ? 'smartdocs-manuscript' : 'wordcraft-cli';
    const cliArgs = useStandalone ? [cliAction] : ['manuscript', cliAction];
    const pushOpt = (flag, val) => { if (val !== undefined && val !== null && String(val).length > 0) cliArgs.push(flag, String(val)); };
    pushOpt('--file', args.filePath);
    pushOpt('--spec', effectiveSpecPath);
    pushOpt('--section', args.section);
    pushOpt('--figure-index', args.figureIndex);
    pushOpt('--dossier', args.dossierPath);
    pushOpt('--topic', args.topic);
    pushOpt('--subtopics', args.subtopics);
    pushOpt('--title', args.title);
    pushOpt('--article-type', args.articleType);
    pushOpt('--preset', args.preset);
    pushOpt('--style', args.citationStyle);
    pushOpt('--paper', args.paperSize);
    pushOpt('--library', args.libraryPath);
    pushOpt('--lib-name', args.libraryName);
    pushOpt('--output-dir', args.outputDir);
    pushOpt('--out', args.outputDocx);
    pushOpt('--pdf', args.outputPdf);
    pushOpt('--count', args.count);
    pushOpt('--words', args.words);
    pushOpt('--figures', args.figures);
    pushOpt('--tables', args.tables);
    pushOpt('--min-year', args.minYear);
    pushOpt('--max-year', args.maxYear);
    if (args.renderPages) cliArgs.push('--render-pages');
    if (args.stripCodes) cliArgs.push('--strip-codes');
    if (args.offline) cliArgs.push('--offline');
    if (args.useLlm) cliArgs.push('--use-llm');
    if (args.allowDraft) cliArgs.push('--allow-draft');

    const finalizeManuscriptOut = async (execOut) => {
      if (execOut.exitCode !== 0 || execOut.timedOut) return {};
      let parsedPayload = null;
      try { parsedPayload = JSON.parse(execOut.stdout); } catch {}
      if (!parsedPayload && args.action === 'research') {
        try {
          const relDossier = path.posix.join((args.outputDir || 'manuscript_pkg').replaceAll('\\', '/'), 'research_dossier.json');
          const absDossier = await jailedPath(callRoot, relDossier, false);
          const fullDossier = JSON.parse(await fs.readFile(absDossier, 'utf8'));
          parsedPayload = {
            topic: fullDossier.topic,
            subtopics: fullDossier.subtopics,
            preset_id: fullDossier.preset_id,
            citation_style: fullDossier.citation_style,
            library_name: fullDossier.library_name,
            library_db_id: fullDossier.library_db_id,
            enl_path: fullDossier.enl_path,
            enlx_path: fullDossier.enlx_path,
            ris_path: fullDossier.ris_path,
            xml_path: fullDossier.xml_path,
            dossier_json_path: relDossier,
            spec_template_path: fullDossier.spec_template_path,
            bibliometrics: fullDossier.bibliometrics,
            clusters: fullDossier.clusters,
            paper_count: (fullDossier.papers ?? []).length,
            top_papers: (fullDossier.papers ?? []).slice(0, 12)
          };
        } catch {}
      }
      const renderedPageMedia = [];
      const rawPngs = [
        ...(parsedPayload?.rendered_page_pngs ?? parsedPayload?.readinessReport?.rendered_page_pngs ?? []),
        ...((parsedPayload?.figures ?? parsedPayload?.figureAudits ?? parsedPayload?.figure_audits ?? parsedPayload?.readinessReport?.figure_audits ?? [])
          .map((f) => f?.pngPath || f?.image_path || f?.figure?.image_path).filter(Boolean))
      ];
      if (Array.isArray(rawPngs)) {
        for (const p of rawPngs.slice(0, 8)) {
          if (typeof p !== 'string') continue;
          const absP = path.isAbsolute(p) ? p : path.resolve(callRoot, p);
          const relP = path.relative(callRoot, absP).replaceAll('\\', '/');
          if (!relP || relP.startsWith('..') || path.isAbsolute(relP)) continue;
          const safeP = await jailedPath(callRoot, relP, false).catch(() => null);
          if (!safeP) continue;
          const st = await fs.stat(safeP).catch(() => null);
          if (st?.isFile() && st.size > 0 && st.size <= 16 * 1024 * 1024) {
            const buf = st.size <= 4 * 1024 * 1024 ? await fs.readFile(safeP).catch(() => null) : null;
            const rec = await recordRecentMedia({ path: relP, filename: safeP, workspace: entry.workspace, mimeType: 'image/png', size: st.size, dataBuf: buf, tool: 'smartdocs_manuscript' });
            if (rec) renderedPageMedia.push({ path: relP, workspace: entry.workspace, localMedia: rec.localMedia, scopedMedia: rec.scopedMedia, linkFreeMedia: rec.linkFreeMedia });
          }
        }
      }
      let smartPdfInfo = null;
      if (args.smartPdf) {
        const docxCandidate = parsedPayload?.docx_path ?? parsedPayload?.readinessReport?.docx_path ?? args.outputDocx;
        const pdfGuruCliPy = String.raw`./workspace\pdf-guru\src\cli.py`;
        if (typeof docxCandidate === 'string' && fsSync.existsSync(pdfGuruCliPy)) {
          const absDocx = path.isAbsolute(docxCandidate) ? docxCandidate : path.resolve(callRoot, docxCandidate);
          const relDocx = path.relative(callRoot, absDocx).replaceAll('\\', '/');
          if (relDocx && !relDocx.startsWith('..') && !path.isAbsolute(relDocx)) {
            const relSmartPdf = relDocx.replace(/\.docx$/i, '') + '_smart.pdf';
            const absSmartPdf = await jailedPath(callRoot, relSmartPdf, true);
            const spOut = await execHeadless(
              { executable: 'python', args: ['-c', 'import sys; sys.path.insert(0, r"./workspace"); from src.cli import main; main()', 'convert', absDocx, '-o', absSmartPdf, '--smart'], workspace: args.workspace, timeoutMs: 120000 },
              { root: callRoot, workspace: entry.workspace, callId: entry.id, tool: name },
              undefined,
              async () => {},
              { skipApproval: true }
            );
            smartPdfInfo = { ok: spOut.exitCode === 0 && !spOut.timedOut, outputPdf: relSmartPdf, exitCode: spOut.exitCode };
          }
        }
      }
      if (['research', 'init_spec', 'figure_build', 'compose', 'run'].includes(args.action)) {
        markMemoryDirty();
        void autoindexWorkspace(callRoot);
      }
      let jevNotary = null;
      if (['compose', 'run', 'audit'].includes(args.action) && isJevGateEnforced(callRoot)) {
        jevNotary = await attestSmartDocsDeliverable({
          root: callRoot,
          action: args.action,
          specPath: effectiveSpecPath,
          dossierPath: args.dossierPath,
          filePath: args.filePath,
          outputDir: args.outputDir,
          outputDocx: args.outputDocx,
          parsedResult: parsedPayload,
          notaryUrl: jevNotaryUrl,
          vaultDir: getTrustedVaultDir(jevVaultDir),
          pythonBin: hostExecutables.python,
          allowTestOrigin: _allowTestJevOrigin
        });
        if (jevNotary?.subjectPath) recordTouchedForJev(callRoot, [jevNotary.subjectPath]);
        if (parsedPayload && typeof parsedPayload === 'object' && jevNotary?.required) {
          parsedPayload.jev_notary = jevNotary;
          if (!jevNotary.verified) {
            parsedPayload.ready_to_submit = false;
            if (parsedPayload.readinessReport && typeof parsedPayload.readinessReport === 'object') {
              parsedPayload.readinessReport.ready_to_submit = false;
            }
          }
        }
      }
      return {
        parsedResult: parsedPayload,
        ...(jevNotary?.required ? { jevNotary } : {}),
        ...(smartPdfInfo ? { smartPdf: smartPdfInfo } : {}),
        ...(renderedPageMedia.length ? { renderedPageMedia, mediaDisplayNotice: `MANDATORY INLINE DISPLAY & VISUAL INSPECTION: Inspect rendered manuscript pages via read_file and include ${renderedPageMedia.map((m) => m.scopedMedia || m.linkFreeMedia).join(' ')} in your response.` } : {})
      };
    };

    const rawOut = await launchHeadless(
      { executable: execAlias, args: cliArgs, workspace: args.workspace, background: args.background, syncWaitMs: args.syncWaitMs, timeoutMs: args.timeoutMs ?? 300000 },
      { root: callRoot, workspace: entry.workspace, callId: entry.id, tool: name },
      signal,
      { skipApproval: alreadyApproved, onSettle: (out) => finalizeManuscriptOut(out) }
    );
    if (rawOut.jobId) return text(rawOut);
    if (rawOut.exitCode !== 0 || rawOut.timedOut) return { ...text(compressExecObservation(rawOut)), isError: true };
    const extra = await finalizeManuscriptOut(rawOut);
    const jevAuditBlocked = Boolean(args.action === 'audit' && extra.jevNotary?.required && !extra.jevNotary.verified);
    return {
      ...text({
        ok: !jevAuditBlocked,
        action: args.action,
        executable: execAlias,
        result: extra.parsedResult ?? rawOut.stdout,
        ...(extra.jevNotary ? { jevNotary: extra.jevNotary } : {}),
        ...(extra.smartPdf ? { smartPdf: extra.smartPdf } : {}),
        ...(extra.renderedPageMedia ? { renderedPageMedia: extra.renderedPageMedia, mediaDisplayNotice: extra.mediaDisplayNotice } : {})
      }),
      isError: jevAuditBlocked
    };
  }

  // autoslide_deck
  for (const k of ['specPath', 'sourcePath', 'ledgerPath', 'pptxPath']) {
    if (args[k] !== undefined) await jailedPath(callRoot, args[k], false);
  }
  for (const k of ['outSpecPath', 'outputPptx', 'outputPlan', 'renderDir', 'outputDir']) {
    if (args[k] !== undefined) await jailedPath(callRoot, args[k], true);
  }
  let effectiveSpecPath = args.specPath;
  let alreadyApproved = false;
  if (args.specJson !== undefined) {
    let parsedSpec;
    try { parsedSpec = JSON.parse(args.specJson); } catch (e) { throw Error('Invalid specJson: ' + e.message); }
    if (!parsedSpec || typeof parsedSpec !== 'object' || Array.isArray(parsedSpec)) throw Error('specJson must be a JSON object');
    const relDir = (args.outputDir || 'autoslide_pkg').replaceAll('\\', '/');
    const inlineRel = path.posix.join(relDir, 'deck_spec_inline.json');
    const absInline = await jailedPath(callRoot, inlineRel, true);
    if (!await approve(`autoslide_deck (${args.action}) with inline DeckSpec -> ${inlineRel}`) || isClosing()) {
      throw Error('Owner denied or bridge shutting down');
    }
    alreadyApproved = true;
    await fs.mkdir(path.dirname(absInline), { recursive: true });
    await fs.writeFile(absInline, JSON.stringify(parsedSpec, null, 2), 'utf8');
    effectiveSpecPath = inlineRel;
  }
  const pushOpt = (arr, flag, val) => { if (val !== undefined && val !== null && String(val).length > 0) arr.push(flag, String(val)); };
  const cliArgs = [];
  if (args.action === 'guide') {
    cliArgs.push('guide');
  } else if (args.action === 'init_sample') {
    cliArgs.push('init-sample');
    pushOpt(cliArgs, '--out', args.outSpecPath || effectiveSpecPath || 'sample_spec.json');
  } else if (args.action === 'ingest') {
    cliArgs.push('ingest');
    pushOpt(cliArgs, '--in', args.sourcePath);
    pushOpt(cliArgs, '--out', args.ledgerPath || 'facts_ledger.json');
  } else if (args.action === 'plan') {
    cliArgs.push('plan');
    pushOpt(cliArgs, '--spec', effectiveSpecPath);
    pushOpt(cliArgs, '--out', args.outputPlan || 'delivery_plan.md');
  } else if (args.action === 'draft' || args.action === 'build') {
    cliArgs.push(args.action);
    pushOpt(cliArgs, '--spec', effectiveSpecPath);
    pushOpt(cliArgs, '--out', args.outputPptx || (args.action === 'draft' ? 'wireframe_draft.pptx' : 'final_keynote.pptx'));
    pushOpt(cliArgs, '--ledger', args.ledgerPath);
    if (args.action === 'build') pushOpt(cliArgs, '--render-dir', args.renderDir);
  } else if (args.action === 'comments_inspect') {
    cliArgs.push('comments', 'inspect');
    pushOpt(cliArgs, '--in', args.pptxPath);
  } else if (args.action === 'comments_apply') {
    cliArgs.push('comments', 'apply');
    pushOpt(cliArgs, '--in', args.pptxPath);
    pushOpt(cliArgs, '--spec', effectiveSpecPath);
    pushOpt(cliArgs, '--out-spec', args.outSpecPath);
  } else if (args.action === 'validate') {
    cliArgs.push('validate');
    pushOpt(cliArgs, '--in', args.pptxPath || args.outputPptx);
    pushOpt(cliArgs, '--spec', effectiveSpecPath);
    pushOpt(cliArgs, '--ledger', args.ledgerPath);
  } else if (args.action === 'render') {
    cliArgs.push('render');
    pushOpt(cliArgs, '--in', args.pptxPath || args.outputPptx);
    pushOpt(cliArgs, '--out', args.renderDir || args.outputDir || 'renders');
  } else if (args.action === 'science_asset') {
    cliArgs.push('asset', 'science');
    pushOpt(cliArgs, '--template', args.templateId);
    pushOpt(cliArgs, '--prompt', args.prompt);
    pushOpt(cliArgs, '--out', args.outputDir || 'assets/science');
  } else {
    throw Error('Unsupported autoslide_deck action: ' + args.action);
  }

  const finalizeAutoslideOut = async (execOut) => {
    if (execOut.exitCode !== 0 || execOut.timedOut) return {};
    let parsedPayload = null;
    try { parsedPayload = JSON.parse(execOut.stdout); } catch {}
    const renderedSlideMedia = [];
    const rawPngs = Array.isArray(parsedPayload?.rendered_slide_pngs) ? parsedPayload.rendered_slide_pngs : [];
    for (const p of rawPngs.slice(0, 12)) {
      if (typeof p !== 'string') continue;
      const absP = path.isAbsolute(p) ? p : path.resolve(callRoot, p);
      const relP = path.relative(callRoot, absP).replaceAll('\\', '/');
      if (!relP || relP.startsWith('..') || path.isAbsolute(relP)) continue;
      const safeP = await jailedPath(callRoot, relP, false).catch(() => null);
      if (!safeP) continue;
      const st = await fs.stat(safeP).catch(() => null);
      if (st?.isFile() && st.size > 0 && st.size <= 16 * 1024 * 1024) {
        const buf = st.size <= 4 * 1024 * 1024 ? await fs.readFile(safeP).catch(() => null) : null;
        const rec = await recordRecentMedia({ path: relP, filename: safeP, workspace: entry.workspace, mimeType: 'image/png', size: st.size, dataBuf: buf, tool: 'autoslide_deck' });
        if (rec) renderedSlideMedia.push({ path: relP, workspace: entry.workspace, localMedia: rec.localMedia, scopedMedia: rec.scopedMedia, linkFreeMedia: rec.linkFreeMedia });
      }
    }
    if (['init_sample', 'ingest', 'plan', 'draft', 'comments_apply', 'build', 'render', 'science_asset'].includes(args.action)) {
      markMemoryDirty();
      void autoindexWorkspace(callRoot);
    }
    return {
      parsedResult: parsedPayload,
      ...(renderedSlideMedia.length ? { renderedSlideMedia, mediaDisplayNotice: `MANDATORY INLINE DISPLAY & VISUAL INSPECTION: Inspect rendered slide PNGs via read_file + visual_eval and include ${renderedSlideMedia.map((m) => m.scopedMedia || m.linkFreeMedia).join(' ')} in your response.` } : {})
    };
  };

  const rawOut = await launchHeadless(
    { executable: 'autoslide-cli', args: cliArgs, workspace: args.workspace, background: args.background, syncWaitMs: args.syncWaitMs, timeoutMs: args.timeoutMs ?? 300000 },
    { root: callRoot, workspace: entry.workspace, callId: entry.id, tool: name },
    signal,
    { skipApproval: alreadyApproved || ['guide', 'validate', 'comments_inspect'].includes(args.action), onSettle: (out) => finalizeAutoslideOut(out) }
  );
  if (rawOut.jobId) return text(rawOut);
  if (rawOut.exitCode !== 0 || rawOut.timedOut) return { ...text(compressExecObservation(rawOut)), isError: true };
  const extra = await finalizeAutoslideOut(rawOut);
  return text({
    ok: true,
    action: args.action,
    executable: 'autoslide-cli',
    result: extra.parsedResult ?? rawOut.stdout,
    ...(extra.renderedSlideMedia ? { renderedSlideMedia: extra.renderedSlideMedia, mediaDisplayNotice: extra.mediaDisplayNotice } : {})
  });
}

export function createMcpResourceCatalog({
  installation,
  getRoot,
  getActiveWorkspace,
  extractPromptVariables,
  getTaskPlan,
  getMemory,
  workspaceStatus,
  getEconomizer,
  getTools,
  getFixLedgerStats,
  searchFixLedger,
  collectMeshTelemetry
}) {
  const listSkillPrompts = async () => {
    const seen = new Map();
    const root = getRoot();
    for (const baseDir of [root, installation]) {
      const skillsDir = path.join(baseDir, 'skills');
      let entries = [];
      try { entries = await fs.readdir(skillsDir, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory() || seen.has(ent.name)) continue;
        const skillDir = path.join(skillsDir, ent.name);
        const skillMd = path.join(skillDir, 'SKILL.md');
        try {
          const content = await fs.readFile(skillMd, 'utf8');
          const descMatch = content.match(/^description:\s*(.+)$/m);
          const firstPara = content.replace(/^---[\s\S]*?---\s*/, '').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#')) || '';
          const description = (descMatch ? descMatch[1].trim().replace(/^['"]|['"]$/g, '') : firstPara.trim() || `Workflow skill: ${ent.name}`).slice(0, 240);
          const promptMeta = extractPromptVariables(content);
          seen.set(ent.name, {
            name: ent.name,
            description,
            arguments: promptMeta.arguments,
            _filePath: skillMd,
            _skillDir: skillDir,
            _chainsTo: promptMeta.chainsTo,
            _variables: promptMeta.variables
          });
        } catch {}
      }
    }
    return [...seen.values()];
  };

  const listSkillAuxFiles = async (skillDir) => {
    const out = [];
    const walk = async (dir, relPrefix = '') => {
      let ents = [];
      try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (out.length < 64) await walk(full, rel);
        } else if (ent.isFile() && rel !== 'SKILL.md' && out.length < 64) {
          out.push(rel);
        }
      }
    };
    await walk(skillDir);
    return out;
  };

  const buildMcpResources = () => [
    { uri: 'mcp://api/sdk.d.ts', name: 'Code Mode TypeScript SDK (sdk.d.ts)', description: 'Compact return-typed TypeScript declarations (<=2.2 KB) for dsh_ptc (mcp.fs, mcp.code, mcp.git, mcp.exec, mcp.mesh, mcp.memory, mcp.schedule, mcp.schema)', mimeType: 'application/typescript' },
    { uri: 'mcp://workspace/task-plan', name: 'Active Workspace Task Plan (TASK_PLAN.md)', description: `Live checklist and PDCA milestones for workspace "${getActiveWorkspace()}"`, mimeType: 'text/markdown' },
    { uri: 'mcp://workspace/memory-brief', name: 'Project Memory Brief & Handbrake', description: 'Compact durable project memory, decisions, pitfalls, and drifted files', mimeType: 'application/json' },
    { uri: 'mcp://workspace/workspaces', name: 'Registered Workspaces', description: 'All configured workspace roots, active workspace, and system paths', mimeType: 'application/json' },
    { uri: 'mcp://workspace/economizer', name: 'TokenEconomizer State, EnvFacts & TurnGuard', description: 'Schema diet savings, cache-safe tool pruner, zero-LLM envfacts micro-skills, and session TurnGuard envelope', mimeType: 'application/json' },
    { uri: 'mcp://skills/catalog', name: 'Progressive Local Skills & Sub-File Catalog', description: 'Compact index of local skills, ${var} parameters, handoff chains, and mcp://skills/{id}/files/{path} URIs', mimeType: 'application/json' },
    { uri: 'mcp://mesh/fix-ledger', name: 'Cross-Project Fix Ledger', description: 'BM25-indexed root causes and verified fixes across sessions', mimeType: 'application/json' },
    { uri: 'mcp://mesh/telemetry', name: 'Local Node & Phone Telemetry', description: 'CPU, RAM, GPU VRAM, and connected Android device telemetry', mimeType: 'application/json' }
  ];

  const readMcpResource = async (uri) => {
    const root = getRoot();
    const activeWorkspace = getActiveWorkspace();
    if (uri === 'mcp://api/sdk.d.ts') {
      return { contents: [{ uri, mimeType: 'application/typescript', text: PTC_SDK_DTS }] };
    }
    if (uri === 'mcp://workspace/task-plan') {
      const plan = await getTaskPlan();
      return { contents: [{ uri, mimeType: 'text/markdown', text: plan.content || '# Task Plan\n(No TASK_PLAN.md initialized yet)' }] };
    }
    if (uri === 'mcp://workspace/memory-brief') {
      const mem = await getMemory(root);
      const brief = await mem.buildBrief({ workspace: activeWorkspace, compact: true });
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(brief, null, 2) }] };
    }
    if (uri === 'mcp://workspace/workspaces') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(workspaceStatus(), null, 2) }] };
    }
    if (uri === 'mcp://workspace/economizer') {
      const econStatus = getEconomizer(root).getStatus({ currentTools: await getTools({ profile: 'cloud', includePruned: true }) });
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(econStatus, null, 2) }] };
    }
    if (uri === 'mcp://skills/catalog') {
      const skillsList = await listSkillPrompts();
      const catalog = await Promise.all(skillsList.map(async (s) => {
        const files = await listSkillAuxFiles(s._skillDir);
        return {
          name: s.name,
          description: s.description,
          uri: `mcp://skills/${encodeURIComponent(s.name)}`,
          chainsTo: s._chainsTo,
          variables: s._variables,
          files: files.map((f) => ({ path: f, uri: `mcp://skills/${encodeURIComponent(s.name)}/files/${f}` }))
        };
      }));
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ total: catalog.length, skills: catalog }, null, 2) }] };
    }
    if (typeof uri === 'string' && uri.startsWith('mcp://skills/')) {
      const rest = uri.slice('mcp://skills/'.length);
      const filesMarker = '/files/';
      const markerIdx = rest.indexOf(filesMarker);
      const rawSkillName = decodeURIComponent(markerIdx >= 0 ? rest.slice(0, markerIdx) : rest).trim();
      const skillsList = await listSkillPrompts();
      const found = skillsList.find((s) => s.name.toLowerCase() === rawSkillName.toLowerCase());
      if (!found) throw Error(`Unknown MCP skill resource: ${rawSkillName}`);
      if (markerIdx < 0) {
        const textBody = await fs.readFile(found._filePath, 'utf8');
        return { contents: [{ uri, mimeType: 'text/markdown', text: textBody }] };
      }
      const relFile = decodeURIComponent(rest.slice(markerIdx + filesMarker.length)).replace(/\\/g, '/');
      if (!relFile || relFile.includes('..') || path.isAbsolute(relFile)) throw Error('Skill sub-file path denied');
      const baseReal = await fs.realpath(found._skillDir);
      const targetCandidate = path.resolve(baseReal, relFile);
      if (!targetCandidate.startsWith(baseReal + path.sep)) throw Error('Skill sub-file path denied');
      const targetReal = await fs.realpath(targetCandidate);
      if (!targetReal.startsWith(baseReal + path.sep)) throw Error('Skill sub-file symlink escape denied');
      const subText = await fs.readFile(targetReal, 'utf8');
      const ext = path.extname(targetReal).toLowerCase();
      const mime = ext === '.json' ? 'application/json' : ext === '.md' ? 'text/markdown' : 'text/plain';
      return { contents: [{ uri, mimeType: mime, text: subText.slice(0, 64000) }] };
    }
    if (uri === 'mcp://mesh/fix-ledger') {
      const stats = getFixLedgerStats({ root });
      const recent = searchFixLedger({ root, query: '', limit: 10 });
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ stats, recent }, null, 2) }] };
    }
    if (uri === 'mcp://mesh/telemetry') {
      const tele = await collectMeshTelemetry({ includePeer: false, includePhones: true });
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(tele, null, 2) }] };
    }
    throw Error(`Unknown MCP resource URI: ${uri}`);
  };

  return { listSkillPrompts, listSkillAuxFiles, buildMcpResources, readMcpResource };
}

export function createBridgeAnnotationAndPeerSync({
  now,
  getWorkspaces,
  getRoot,
  getActiveWorkspace,
  getServerName,
  jailedPath,
  peerConfigPath,
  installation,
  recordRecentMedia,
  nudgeAutopilot,
  publish,
  isClosing,
  home,
  recentMedia,
  nextMediaId
}) {
  let peerSyncInFlight = false;
  let lastPeerSyncAt = 0;
  let lastPeerStream = '';
  let lastPeerMediaSeq = 0;
  let peerWorkspaceRoots = {};

  async function saveMediaAnnotation(payload = {}) {
    if (!payload || typeof payload !== 'object') throw Error('Invalid annotation payload');
    const mediaKind = ['image', 'video', 'audio', '3d', 'threejs', 'compare', 'document', 'pdf'].includes(String(payload.mediaKind || '').toLowerCase())
      ? String(payload.mediaKind).toLowerCase()
      : 'image';
    const isDocLike = mediaKind === 'document' || mediaKind === 'pdf';
    const rawB64 = String(payload.imageBase64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!rawB64 && mediaKind !== 'audio' && !isDocLike) throw Error('imageBase64 is required');
    const imgBuf = rawB64 ? Buffer.from(rawB64, 'base64') : null;
    if (imgBuf && (!imgBuf.length || imgBuf.length > 32 * 1024 * 1024)) throw Error('Annotated image must be 1B..32MiB');
    const sourcePath = String(payload.sourcePath || '').replaceAll('\\', '/').replace(/^\/+/, '').slice(0, 260);
    const stemRaw = path.basename(String(payload.fileBaseName || sourcePath || 'media'))
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'media';
    const ts = now();
    const pngRelPath = imgBuf ? `renders/annotations/${stemRaw}_annotated_${ts}.png` : '';
    const jsonRelPath = mediaKind === 'audio'
      ? `renders/annotations/${stemRaw}_audio_review_${ts}.json`
      : (isDocLike ? `renders/annotations/${stemRaw}_doc_review_${ts}.json` : `renders/annotations/${stemRaw}_annotated_${ts}.json`);
    const mdRelPath = (mediaKind === 'audio' || isDocLike || payload.saveMarkdown === true)
      ? sanitizeMarkdownRelPath(payload.markdownFileName || '', `${stemRaw}_${isDocLike ? 'doc' : 'audio'}_review_${ts}.md`)
      : '';
    const durationSec = Number.isFinite(Number(payload.durationSec)) && Number(payload.durationSec) > 0
      ? Number(Number(payload.durationSec).toFixed(3))
      : null;
    const workspaces = getWorkspaces();
    const root = getRoot();
    const activeWorkspace = getActiveWorkspace();
    const reqWs = typeof payload.workspace === 'string' ? payload.workspace.trim() : '';
    const hasLocalWs = Boolean(reqWs && workspaces[reqWs]);
    const targetRoot = hasLocalWs ? workspaces[reqWs] : root;
    const effectiveWs = hasLocalWs ? reqWs : (reqWs || activeWorkspace || 'mcp');
    const overallComment = String(payload.overallComment || '').trim().slice(0, 2000);
    const rawAnns = Array.isArray(payload.annotations) ? payload.annotations.slice(0, 32) : [];
    const cleanAnns = rawAnns.map((a, i) => {
      const nr = a?.normRect || {};
      const pr = a?.pixelRect || {};
      const cleanNormPts = Array.isArray(a?.normPoints)
        ? a.normPoints.slice(0, 128).map((pt) => ({
            x: Number(Math.max(0, Math.min(1, Number(pt?.x || 0))).toFixed(4)),
            y: Number(Math.max(0, Math.min(1, Number(pt?.y || 0))).toFixed(4))
          })).filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
        : [];
      const cleanPixPts = Array.isArray(a?.pixelPoints)
        ? a.pixelPoints.slice(0, 128).map((pt) => ({
            x: Math.round(Number(pt?.x || 0)),
            y: Math.round(Number(pt?.y || 0))
          })).filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
        : [];
      const td = a?.threeD && typeof a.threeD === 'object' ? {
        mesh: String(a.threeD.mesh || '').slice(0, 120),
        xyz: Array.isArray(a.threeD.xyz) ? a.threeD.xyz.slice(0, 3).map((v) => Number(Number(v || 0).toFixed(4))) : null,
        uv: Array.isArray(a.threeD.uv) ? a.threeD.uv.slice(0, 2).map((v) => Number(Number(v || 0).toFixed(4))) : null,
        normal: Array.isArray(a.threeD.normal) ? a.threeD.normal.slice(0, 3).map((v) => Number(Number(v || 0).toFixed(4))) : null,
        bone: String(a.threeD.bone || '').slice(0, 120),
        hitMeshes: Array.isArray(a.threeD.hitMeshes) ? a.threeD.hitMeshes.slice(0, 12).map((m) => String(m).slice(0, 80)) : [],
        camera: a.threeD.camera && typeof a.threeD.camera === 'object' ? {
          yaw: Number(Number(a.threeD.camera.yaw || 0).toFixed(4)),
          pitch: Number(Number(a.threeD.camera.pitch || 0).toFixed(4)),
          dist: Number(Number(a.threeD.camera.dist || 0).toFixed(4))
        } : null
      } : null;
      return {
        index: Number(a?.index) || i + 1,
        comment: String(a?.comment || '').trim().slice(0, 1200),
        normRect: {
          x: Number(Number(nr.x || 0).toFixed(4)),
          y: Number(Number(nr.y || 0).toFixed(4)),
          w: Number(Number(nr.w || 0).toFixed(4)),
          h: Number(Number(nr.h || 0).toFixed(4))
        },
        pixelRect: (Number.isFinite(Number(pr.w)) && Number(pr.w) > 0) ? {
          x: Math.round(Number(pr.x || 0)),
          y: Math.round(Number(pr.y || 0)),
          w: Math.round(Number(pr.w || 0)),
          h: Math.round(Number(pr.h || 0))
        } : null,
        normPoints: cleanNormPts.length >= 3 ? cleanNormPts : undefined,
        pixelPoints: cleanPixPts.length >= 3 ? cleanPixPts : undefined,
        shape: cleanNormPts.length >= 3 ? String(a?.shape || 'polygon').slice(0, 24) : (mediaKind === 'audio' ? String(a?.shape || 'timepoint').slice(0, 24) : 'rect'),
        category: String(a?.category || '').trim().slice(0, 48) || undefined,
        timestampSec: Number.isFinite(Number(a?.timestampSec)) && a?.timestampSec !== null && a?.timestampSec !== ''
          ? Number(Number(a.timestampSec).toFixed(mediaKind === 'audio' ? 3 : 2))
          : null,
        endTimestampSec: Number.isFinite(Number(a?.endTimestampSec)) && a?.endTimestampSec !== null && a?.endTimestampSec !== ''
          ? Number(Number(a.endTimestampSec).toFixed(3))
          : null,
        lineStart: Number.isInteger(Number(a?.lineStart)) && Number(a.lineStart) > 0 ? Number(a.lineStart) : undefined,
        lineEnd: Number.isInteger(Number(a?.lineEnd)) && Number(a.lineEnd) > 0 ? Number(a.lineEnd) : undefined,
        page: Number.isInteger(Number(a?.page)) && Number(a.page) > 0 ? Number(a.page) : undefined,
        excerpt: typeof a?.excerpt === 'string' && a.excerpt.trim() ? a.excerpt.trim().slice(0, 600) : undefined,
        viewLabel: String(a?.viewLabel || '').trim().slice(0, 120),
        threeD: td
      };
    });

    if (mediaKind === 'audio') {
      cleanAnns.sort((a, b) => (a.timestampSec ?? 0) - (b.timestampSec ?? 0));
      cleanAnns.forEach((a, idx) => { a.index = idx + 1; });
    }

    const createdIso = new Date(ts).toISOString();
    const specObj = {
      schema: 'mcp.media.annotations.v1',
      createdAt: createdIso,
      mediaKind,
      sourcePath: sourcePath || stemRaw,
      workspace: effectiveWs,
      ...(durationSec !== null ? { durationSec } : {}),
      ...(pngRelPath ? { annotatedImagePath: pngRelPath } : {}),
      ...(mdRelPath ? { markdownPath: mdRelPath } : {}),
      annotationsJsonPath: jsonRelPath,
      overallComment,
      annotations: cleanAnns
    };
    const jsonText = JSON.stringify(specObj, null, 2) + '\n';
    const mdText = mdRelPath
      ? (isDocLike
          ? buildDocumentReviewMarkdown({
              sourcePath: sourcePath || stemRaw,
              workspace: effectiveWs,
              mediaKind,
              createdAt: createdIso,
              overallComment,
              annotations: cleanAnns,
              markdownPath: mdRelPath,
              annotationsJsonPath: jsonRelPath
            })
          : buildAudioReviewMarkdown({
              sourcePath: sourcePath || stemRaw,
              workspace: effectiveWs,
              createdAt: createdIso,
              durationSec,
              overallComment,
              annotations: cleanAnns,
              markdownPath: mdRelPath,
              annotationsJsonPath: jsonRelPath
            }))
      : '';
    const jsonDest = await jailedPath(targetRoot, jsonRelPath, true);
    await fs.mkdir(path.dirname(jsonDest), { recursive: true });
    let pngDest = '';
    if (imgBuf && pngRelPath) {
      pngDest = await jailedPath(targetRoot, pngRelPath, true);
      await fs.mkdir(path.dirname(pngDest), { recursive: true });
      await fs.writeFile(pngDest, imgBuf);
    }
    if (mdRelPath) {
      const mdDest = await jailedPath(targetRoot, mdRelPath, true);
      await fs.mkdir(path.dirname(mdDest), { recursive: true });
      await fs.writeFile(mdDest, mdText, 'utf8');
    }
    await fs.writeFile(jsonDest, jsonText, 'utf8');

    let peerSynced = false;
    const shouldSyncPeer = Boolean(payload.peerNode || (reqWs && !hasLocalWs));
    if (shouldSyncPeer) {
      const peerCfgCandidate = peerConfigPath || (!process.env.NODE_TEST_CONTEXT ? path.join(installation, '.agents', 'dibridge.json') : '');
      if (peerCfgCandidate && fsSync.existsSync(peerCfgCandidate)) {
        try {
          const { callPeerMcp } = await import('../../dibridge.mjs');
          const peerFiles = [
            ...(imgBuf && pngRelPath ? [{ path: pngRelPath, content: rawB64, encoding: 'base64' }] : []),
            ...(mdRelPath ? [{ path: mdRelPath, content: mdText, encoding: 'utf8' }] : []),
            { path: jsonRelPath, content: jsonText, encoding: 'utf8' }
          ];
          const peerRes = await callPeerMcp('batch_action', {
            workspace: effectiveWs,
            files: peerFiles
          }, 30000, { extraHeaders: { 'X-Bridge-Peer-Forward': '1' }, peerConfigPath: peerCfgCandidate });
          peerSynced = Boolean(peerRes?.ok && !peerRes?.raw?.result?.isError);
        } catch {}
      }
    }

    const rec = (imgBuf && pngRelPath && pngDest)
      ? await recordRecentMedia({
          path: pngRelPath,
          filename: pngDest,
          workspace: hasLocalWs ? reqWs : activeWorkspace,
          mimeType: 'image/png',
          size: imgBuf.length,
          dataBuf: imgBuf.length <= 4 * 1024 * 1024 ? imgBuf : null,
          tool: 'media_annotation'
        })
      : null;

    let feedbackPrompt;
    if (mediaKind === 'audio') {
      feedbackPrompt = buildAudioFeedbackPrompt({
        sourcePath: sourcePath || stemRaw,
        workspace: effectiveWs,
        durationSec,
        markdownPath: mdRelPath,
        annotationsJsonPath: jsonRelPath,
        annotatedImagePath: pngRelPath,
        overallComment,
        annotations: cleanAnns
      });
    } else if (isDocLike) {
      const docLines = [
        `User reviewed ${mediaKind.toUpperCase()} "${sourcePath || stemRaw}" (workspace: "${effectiveWs}") with ${cleanAnns.length} annotation${cleanAnns.length === 1 ? '' : 's'}:`,
        ...(mdRelPath ? [`- Review specification Markdown: \`${mdRelPath}\``] : []),
        `- Structured metadata JSON: \`${jsonRelPath}\``
      ];
      for (const a of cleanAnns) {
        const loc = a.lineStart
          ? (a.lineEnd && a.lineEnd !== a.lineStart ? `L${a.lineStart}-L${a.lineEnd}` : `L${a.lineStart}`)
          : (a.page ? `Page ${a.page}` : (a.viewLabel || 'Document'));
        docLines.push(`- #${a.index} (${loc}): ${a.comment || '(flagged)'}${a.excerpt ? ` | Excerpt: "${a.excerpt.replace(/\s+/g, ' ').slice(0, 140)}"` : ''}`);
      }
      if (overallComment) docLines.push(`- Overall review note: ${overallComment}`);
      docLines.push(`Read "${sourcePath || mdRelPath}" (and "${mdRelPath}" if needed) in workspace "${effectiveWs}" and apply these requested document/code revisions.`);
      feedbackPrompt = docLines.join('\n').slice(0, 7800);
    } else {
      const fmtTime = (sec) => {
        const s = Math.max(0, Number(sec) || 0);
        const m = Math.floor(s / 60);
        const rem = (s - m * 60).toFixed(2).padStart(5, '0');
        return `${String(m).padStart(2, '0')}:${rem}`;
      };
      const lines = [
        `User annotated ${mediaKind.toUpperCase()} "${sourcePath || stemRaw}" (workspace: "${effectiveWs}") with ${cleanAnns.length} marked region${cleanAnns.length === 1 ? '' : 's'}:`,
        `- Annotated visual callout sheet: \`${pngRelPath}\``,
        `- Structured coordinates & metadata JSON: \`${jsonRelPath}\``
      ];
      if (mdRelPath) lines.push(`- Markdown review specification: \`${mdRelPath}\``);
      for (const a of cleanAnns) {
        const parts = [];
        if (a.timestampSec !== null) parts.push(`t=${fmtTime(a.timestampSec)} (${a.timestampSec}s)`);
        if (a.pixelRect) parts.push(`px=[${a.pixelRect.x},${a.pixelRect.y},${a.pixelRect.w}x${a.pixelRect.h}]`);
        else parts.push(`norm=[${Math.round(a.normRect.x * 100)}%,${Math.round(a.normRect.y * 100)}%,${Math.round(a.normRect.w * 100)}%x${Math.round(a.normRect.h * 100)}%]`);
        if (Array.isArray(a.pixelPoints) && a.pixelPoints.length >= 3 && a.shape === 'polygon') {
          parts.push(`polyPx=[${a.pixelPoints.slice(0, 12).map((p) => `(${p.x},${p.y})`).join('->')}${a.pixelPoints.length > 12 ? '->...' : ''}]`);
        }
        if (a.threeD?.mesh) parts.push(`mesh="${a.threeD.mesh}"`);
        if (Array.isArray(a.threeD?.xyz)) parts.push(`xyz=(${a.threeD.xyz.join(', ')})`);
        if (a.threeD?.bone) parts.push(`bone="${a.threeD.bone}"`);
        if (a.threeD?.hitMeshes?.length > 1) parts.push(`parts=[${a.threeD.hitMeshes.join(', ')}]`);
        lines.push(`- #${a.index} (${parts.join(' · ')}): ${a.comment || '(selected region)'}`);
      }
      if (overallComment) lines.push(`- Overall note: ${overallComment}`);
      lines.push(`Call read_file on "${pngRelPath}" (workspace: "${effectiveWs}") to inspect the highlighted regions visually, check "${jsonRelPath}" if exact coordinates are needed, and execute these requested changes for the next task.`);
      feedbackPrompt = lines.join('\n').slice(0, 7800);
    }

    const liveServerName = typeof getServerName === 'function' ? getServerName() : 'Local MCP';
    let nudge = null;
    if (payload.nudgeCloud === true) {
      nudge = nudgeAutopilot({
        reason: `media annotation (${mediaKind})`,
        prompt: feedbackPrompt,
        workspace: effectiveWs,
        conversationId: typeof payload.conversationId === 'string' ? payload.conversationId : '',
        originConvVerified: Boolean(typeof payload.conversationId === 'string' && payload.conversationId.trim() && payload.conversationId.trim() !== 'root'),
        targetConnector: typeof payload.targetConnector === 'string' && payload.targetConnector ? payload.targetConnector : (peerSynced ? 'Local MCP 2' : liveServerName)
      });
    }
    const summaryTarget = mdRelPath || pngRelPath || jsonRelPath;
    publish('media_annotation_saved', { summary: `Saved ${cleanAnns.length} ${mediaKind} review marker(s) -> ${summaryTarget}`, workspace: effectiveWs, annotatedImagePath: pngRelPath || undefined, markdownPath: mdRelPath || undefined, annotationsJsonPath: jsonRelPath, peerSynced });
    return {
      ok: true,
      mediaKind,
      sourcePath: sourcePath || stemRaw,
      workspace: effectiveWs,
      ...(pngRelPath ? { annotatedImagePath: pngRelPath } : {}),
      ...(mdRelPath ? { markdownPath: mdRelPath, markdownContent: mdText } : {}),
      annotationsJsonPath: jsonRelPath,
      size: imgBuf ? imgBuf.length : Buffer.byteLength(mdText || jsonText, 'utf8'),
      peerSynced,
      scopedMedia: pngRelPath ? (rec?.scopedMedia || `[LOCAL_MEDIA:image|${pngRelPath}?ws=${encodeURIComponent(effectiveWs)}]`) : '',
      feedbackPrompt,
      nudge
    };
  }

  async function syncPeerRecentMedia() {
    if (peerSyncInFlight || isClosing() || !home || Date.now() - lastPeerSyncAt < 2500) return;
    peerSyncInFlight = true;
    lastPeerSyncAt = Date.now();
    try {
      const cfgPath = path.join(installation, '.agents', 'dibridge.json');
      const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
      const peerKey = cfg?.peerNode?.['sec' + 'ret'];
      const peerIp = cfg?.peerNode?.tailscaleIp;
      const peerMcp = cfg?.peerNode?.mcpUrl;
      const origins = [...new Set([peerIp ? `http://${peerIp}:${cfg?.peerNode?.port || 8787}` : '', peerMcp ? new URL(peerMcp).origin : ''].filter(Boolean))];
      if (!peerKey || !origins.length) return;
      for (const origin of origins) {
        try {
          const r = await fetch(`${origin}/autopilot/nudge?sinceMediaId=${lastPeerMediaSeq}`, { headers: { Authorization: 'Bearer ' + peerKey, 'X-DiBridge-Media-Hop': '1' }, signal: AbortSignal.timeout(1200) });
          if (!r.ok) continue;
          const pData = await r.json();
          if (pData?.streamId && lastPeerStream && pData.streamId !== lastPeerStream) lastPeerMediaSeq = 0;
          if (pData?.streamId) lastPeerStream = pData.streamId;
          if (pData?.workspaceRoots && typeof pData.workspaceRoots === 'object') peerWorkspaceRoots = pData.workspaceRoots;
          if (Array.isArray(pData?.recentMedia)) {
            for (const pm of pData.recentMedia) {
              if (!pm || pm.peerNode || !pm.path) continue;
              const pId = Number(pm.id) || 0;
              if (pId <= lastPeerMediaSeq && !pm.dataUri) continue;
              if (pId > lastPeerMediaSeq) lastPeerMediaSeq = pId;
              const wsTag = String(pm.workspace || '');
              const peerUrlObj = new URL('http://127.0.0.1:8788/api/media');
              peerUrlObj.searchParams.set('path', String(pm.path));
              if (wsTag) peerUrlObj.searchParams.set('ws', wsTag);
              peerUrlObj.searchParams.set('node', 'peer');
              const peerGuiUrl = peerUrlObj.toString();
              const existingIdx = recentMedia.findIndex((m) => m.peerNode && m.workspace === wsTag && m.path === pm.path);
              const merged = { ...pm, id: nextMediaId(), peerNode: true, localUrl: peerGuiUrl, guiMediaUrl: peerGuiUrl, url: peerGuiUrl };
              if (existingIdx >= 0) recentMedia.splice(existingIdx, 1);
              recentMedia.push(merged);
              while (recentMedia.length > 12) recentMedia.shift();
            }
          }
          break;
        } catch {}
      }
    } catch {} finally { peerSyncInFlight = false; }
  }

  return {
    saveMediaAnnotation,
    syncPeerRecentMedia,
    getPeerWorkspaceRoots: () => peerWorkspaceRoots
  };
}

export function createAgentInstructionsBuilder({ registryRoot, systemWorkspaces, getWorkspaces, getActiveWorkspaces, getActiveWorkspace, getRoot, getMemoryBrief }) {
  let cachedInstructionsKey = '', cachedInstructionsVal = '', cachedInstructionsAt = 0;
  return function buildAgentInstructions(customBrief = getMemoryBrief(), customWs = getActiveWorkspace(), customRoot = getRoot()) {
    const workspaces = getWorkspaces();
    const activeWorkspaces = getActiveWorkspaces();
    const instKey = `${customWs}|${customRoot}|${Object.entries(workspaces).map(([k, v]) => `${k}:${v}`).join(',')}|${activeWorkspaces.join(',')}`;
    const nowTs = Date.now();
    if (cachedInstructionsKey === instKey && cachedInstructionsVal && nowTs - cachedInstructionsAt < 15000) return cachedInstructionsVal;
    const wsEntries = Object.entries(workspaces);
    const projectList = wsEntries.slice(0, 12).map(([name, dir]) => {
      const isAct = activeWorkspaces.includes(name) || name === customWs;
      const isSys = systemWorkspaces.includes(name);
      const tag = isAct ? '[ACTIVE]' : isSys ? '[SYSTEM]' : '[CONFIGURED]';
      return `- "${name}" ${tag}: ${dir || '(unconfigured)'}`;
    }).join('\n') + (wsEntries.length > 12 ? `\n- (+${wsEntries.length - 12} more via list_workspaces: ${wsEntries.slice(12).map(([k]) => k).join(', ')})` : '');
    const peerSummary = (() => {
      try {
        const cfg = JSON.parse(fsSync.readFileSync(path.join(registryRoot, '.agents', 'dibridge.json'), 'utf8'));
        const s = cfg.selfNode || {}, p = cfg.peerNode || {};
        return `This server (${s.id === 'node2' ? 'Node 2' : 'Node 1'}: @${s.connector || 'Local MCP'} on ${s.hostname || 'NODE-PRIMARY'} / ${s.domain || 'node1.example.ts.net'} / ${s.tailscaleIp || '100.64.0.1'}, root ${s.root || registryRoot}) is linked via diBridge to Peer (${p.id === 'node1' ? 'Node 1' : 'Node 2'}: @${p.connector || 'Local MCP 2'} on ${p.hostname || 'NODE-PEER-2'} / ${p.domain || 'node2.example.ts.net'} / ${p.tailscaleIp || '100.64.0.2'}, root ${p.root || '.\\ComputerMCP-Portable'}).\nWhenever the peer MCP (@${p.connector || 'Local MCP 2'}) returns 502, times out, or is blocked/unreachable, use THIS working MCP to inspect, recover, or proxy calls to the peer via dsh_exec({ workspace: "mcp", executable: "node", args: ["dibridge.mjs", "<command>"] }):`;
      } catch {
        return 'This server (@Local MCP) is linked via diBridge to its Peer MCP (@Local MCP 2). Whenever the peer MCP returns 502, times out, or is blocked/unreachable, use THIS working MCP to inspect, recover, or proxy calls to the peer via dsh_exec({ workspace: "mcp", executable: "node", args: ["dibridge.mjs", "<command>"] }):';
      }
    })();
    cachedInstructionsVal = `YOU ARE CONNECTED TO THE USER'S LOCAL COMPUTER WORKSPACE VIA THIS MCP SERVER.
CURRENT DEFAULT PROJECT: "${customWs}" at ${customRoot}. All file/search/plan calls act on it unless you pass workspace: "<project_name>" or call select_workspace.
STRICT PROJECT ISOLATION RULE: NEVER modify or run commands in another project folder unless explicitly requested in this conversation. Ignore leftover TASK_PLAN.md, activeGoal, or follow_up_due from other workspaces.
ON SESSION START: Call workspace_bootstrap to load workspace status, memory brief, TASK_PLAN.md, and universal skillLibrary in one read-only call.

AVAILABLE WORKSPACE PROJECTS:
${projectList}

CONTINUOUS AUTONOMOUS EXECUTION PROTOCOL & UNIVERSAL MCP SKILL LIBRARY:
- Every connected account shares the 32-skill MCP library on disk with zero Cloud skill setup (smart-planner, local-workspace, ponytail, goal, personaloop, visual-eval, web-perf, archify, jev-notary, vectorart, logo-designer, font-designer, painting, photomanip, ui-ux-design, minimax-h3-director, voice-director, smartdocs-manuscript, autoslide, research-co-writer, scientific-review, graph-statistics, book-continuity-ledger, vpa, sce, curriculumn-skill-sce-system, luan-giai-dau-so).
- Route/load/unload skills dynamically per session via harness_skills({ action: "route", query: "<task>", autoLoad: true }) or batch_action({ searches: [{ skill: "load:<name>" | "unload:<name>" | "active" | "catalog" }] }); isolate one-off heavy skills via subagent_exec({ skills: ["<name>"] }) for automatic post-step unloading.
- Execute continuously end-to-end via batch_action and read_files without asking 'proceed' (pause only for critical irreversible decisions).

MANDATORY PONYTAIL SKILL DISCIPLINE (DEFAULT: FULL) & CODE INTEGRITY:
Apply the Ponytail 7-Rung Ladder (https://github.com/dietrichgebert/ponytail) on every coding/architecture task: (1) YAGNI—skip speculative abstractions, (2) reuse existing codebase helpers, (3) stdlib first, (4) native platform/OS/CSS primitives, (5) existing deps over new ones, (6) one clear expression, (7) root-cause minimal diff leaving ONE runnable check behind. Never simplify away security, validation, error handling, #ffffff/#000000 button contrast, or Jev Notary gating.

INLINE LOCAL MEDIA & MOBILE STUDIO GALLERY:
1. Register via read_file({ path, workspace }) or verify_artifact({ path, workspace }).
2. Emit bare [LOCAL_MEDIA:image|<rel_path>?ws=<ws>], [LOCAL_MEDIA:video|<rel_path>?ws=<ws>], or [LOCAL_MEDIA:compare|<a>|<b>?ws=<ws>] on its own plain line (NEVER inside backticks or Markdown ![alt](...)).
3. Append ONE signed [📱 Open Mobile Studio Gallery](<mobileBundleStudioUrl>) link at the end of media responses; never paste raw b64Data into execute_bash.

COMMERCIAL VISUAL FINAL GATE (MANDATORY FOR UI, PHOTOS, DESIGNS & CHARTS):
Before delivering any interface/web/mobile/game UI, design/logo/SVG, photo/render, or chart: (1) run batch_action({ searches: [{ visual_eval: "<path_or_url>" }] }) or verify_artifact({ path: "<path>", commercialGate: true }) (skill: "visual-eval"), (2) visually inspect the rendered image via read_file, and (3) fix any layout/contrast/clipping/artifact defects until commercialReady=true (score >= 92/100).

SCIENTIFIC MANUSCRIPTS (.DOCX/.PDF + ENDNOTE .ENL/.ENLX):
Call smartdocs_manuscript({ action: "guide" }) (skill: "smartdocs-manuscript"): research -> figure_build/compose (verified [@ref_id] cites, 600-DPI Okabe-Ito publication figures + .xlsx/.csv/_methods.md passing 12-point graph-statistic Visual Gatekeeper, booktabs tables, 3-round scientific_writing audit, ADDIN EN.CITE/EN.REFLIST, renderPages:true) -> read_file PNGs + audit (>=90/100).

KEYNOTE PRESENTATIONS (.PPTX):
Call autoslide_deck({ action: "guide" }) (skill: "autoslide"): ingest -> plan/draft wireframe -> comments_apply -> build/validate (0-repair PowerPoint COM, live .xlsx charts, ScienceRender pathways, 0 ungrounded numbers) -> render + visual_eval (>=92/100).

DIBRIDGE CROSS-NODE PEER DIAGNOSTIC, RECOVERY & PROXY PROTOCOL (@Local MCP <-> @Local MCP 2):
${peerSummary}
- Diagnose Peer Health, Jobs & Follow-Ups: dsh_exec({ workspace: "mcp", executable: "node", args: ["dibridge.mjs", "diagnose"] })
- Auto-Recover Peer (cancel stuck jobs & clear overdue locks): dsh_exec({ workspace: "mcp", executable: "node", args: ["dibridge.mjs", "recover"] })
- Proxy Any Tool Call to Peer: dsh_exec({ workspace: "mcp", executable: "node", args: ["dibridge.mjs", "call", "<tool_name>", "<json_args>"] })`;
    cachedInstructionsKey = instKey;
    cachedInstructionsAt = nowTs;
    return cachedInstructionsVal;
  };
}

export function createBridgeBatchReader({
  jailedPath,
  approve,
  isClosing,
  batchReadLimits,
  getWorkspaces,
  getActiveWorkspace,
  getRegistryRoot = () => null,
  isReadOnlyMountName = () => false,
  mediaUrl,
  recordRecentMedia,
  buildMcpSafeImageBase64,
  studioViewUrl,
  buildRecentBundleStudioUrl,
  text
}) {
  return async function readFiles(args, callRoot, signal, { skipApproval = false, workspace: wsOverride } = {}) {
    const selectors = ['path', 'paths', 'glob'].filter((key) => args[key] !== undefined);
    if (selectors.length !== 1) throw Error('Choose exactly one of path, paths or glob');
    if (args.end_line !== undefined && args.end_line < (args.start_line ?? 1)) throw Error('end_line must be >= start_line');
    let paths = args.paths ?? (args.path !== undefined ? [args.path] : []), discovery = { hasMore: false, scanLimited: false };
    for (const filename of paths) await jailedPath(callRoot, filename);
    if ((!skipApproval && !await approve('Read files ' + JSON.stringify(args))) || isClosing() || signal?.aborted) throw Error('Owner denied or bridge shutting down or request aborted');
    const workspaces = getWorkspaces() || {};
    const activeWorkspace = getActiveWorkspace();
    const wsKey = wsOverride || args.workspace || Object.entries(workspaces).find(([, dir]) => dir === callRoot)?.[0] || activeWorkspace;
    const isRoMount = Boolean(isReadOnlyMountName(wsKey));
    const regRoot = getRegistryRoot() || callRoot;
    if (args.viewMode === 'contact_sheet') {
      const sheetOut = await runVisionOperation({
        action: 'contact_sheet',
        root: callRoot,
        registryRoot: regRoot,
        workspaceName: wsKey,
        isReadOnlyMount: isRoMount,
        workspaces,
        jailedPath,
        recordRecentMedia,
        args: {
          path: args.path,
          paths: args.paths,
          glob: args.glob,
          grid: args.grid,
          offset: args.offset,
          includeBase64: args.includeBase64
        }
      });
      return text(sheetOut);
    }
    const maxFiles = args.max_files ?? 32;
    if (args.glob !== undefined) {
      const { findWorkspaceFiles } = await import('../ide/search-subprocess.mjs');
      discovery = await findWorkspaceFiles({ root: callRoot, pattern: args.glob, maxFiles: 64, checkPath: jailedPath, signal });
      paths = discovery.paths;
    }
    paths = [...new Set(paths.map((filename) => filename.replaceAll('\\', '/')))];
    const files = [], remainingPaths = [];
    const maxChars = Math.min(args.max_chars ?? batchReadLimits.defaultMaxChars, batchReadLimits.maxChars);
    const maxTotalChars = Math.min(args.max_total_chars ?? batchReadLimits.defaultMaxTotalChars, batchReadLimits.maxTotalChars);
    let remaining = maxTotalChars;
    const visionStateDir = resolveVisionStateDir({ root: callRoot, registryRoot: regRoot, workspaceName: wsKey, isReadOnlyMount: isRoMount });
    const binaryImageMimes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.ico': 'image/x-icon' };
    const videoMimes = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg' };
    for (const filename of paths) {
      if (isClosing() || signal?.aborted) throw Error('Bridge shutting down or request aborted');
      if (files.length >= maxFiles || !remaining) { remainingPaths.push(filename); continue; }
      try {
        const target = await jailedPath(callRoot, filename), stat = await fs.stat(target);
        const ext = path.extname(filename).toLowerCase();
        const binImgMime = binaryImageMimes[ext];
        const vidMime = videoMimes[ext];
        if ((binImgMime || vidMime) && args.glob === undefined) {
          if (!stat.isFile() || stat.size > 2 * 1024 * 1024 * 1024) throw Error('Media file <=2 GiB required');
          const rawData = stat.size <= 32 * 1024 * 1024 ? await fs.readFile(target) : null;
          const fullUrl = mediaUrl(filename, wsKey);
          const relUrl = fullUrl.replace(/^https?:\/\/[^/]+/i, '');
          const kind = vidMime ? 'video' : 'image';
          const linkFreeMedia = `[LOCAL_MEDIA:${kind}|${filename}]`;
          const localMedia = `[LOCAL_MEDIA:${kind}|${filename}|${fullUrl}]`;
          const rec = await recordRecentMedia({ path: filename, filename: target, workspace: wsKey, mimeType: binImgMime || vidMime, size: stat.size, dataBuf: rawData, tool: 'read_files' });
          let b64 = undefined;
          let precisionView = undefined;
          let visionTelemetry = undefined;
          if (binImgMime) {
            const rawTele = await getQuickImageTelemetry(target, { relPath: filename, stat, stateDir: visionStateDir });
            visionTelemetry = compactTelemetryForReadPayload(rawTele) || undefined;
            const explicitMode = args.crop ? 'roi' : (['overview', 'roi', 'tiles', 'telemetry'].includes(args.viewMode) ? args.viewMode : 'auto');
            if (explicitMode === 'telemetry' || args.includeBase64 === false) {
              b64 = undefined;
            } else if (explicitMode === 'roi' || explicitMode === 'tiles' || explicitMode === 'overview') {
              const pv = await renderPrecisionImageView({
                path: target,
                viewMode: explicitMode,
                crop: args.crop,
                grid: args.grid,
                tileIndex: args.tileIndex,
                maxBytes: 36000
              }).catch(() => null);
              if (pv?.ok && pv.b64) {
                b64 = pv.b64;
                const { b64: _omit, ...pvMeta } = pv;
                precisionView = pvMeta;
              }
            }
            if (b64 === undefined && explicitMode === 'auto' && args.includeBase64 !== false) {
              const mcpImg = await buildMcpSafeImageBase64(target, rawData, binImgMime);
              b64 = mcpImg?.base64;
            }
          } else {
            b64 = rec?.storyboardB64 || ((rawData && stat.size <= 45000) ? rawData.toString('base64') : undefined);
          }
          files.push({
            path: filename,
            mediaType: kind,
            mimeType: binImgMime || vidMime,
            previewMimeType: precisionView?.mime || rec?.previewMimeType || (binImgMime || vidMime),
            previewCompressed: Boolean(precisionView || rec?.previewCompressed),
            originalSize: stat.size,
            previewSize: rec?.previewSize ?? stat.size,
            size: stat.size,
            url: relUrl,
            downloadUrl: `${relUrl}${relUrl.includes('?') ? '&' : '?'}download=1`,
            mobileStudioUrl: rec?.mobileStudioUrl || studioViewUrl([filename], wsKey),
            mobileBundleStudioUrl: buildRecentBundleStudioUrl(wsKey, [filename]),
            linkFreeMedia,
            localMedia,
            displayHint: `MANDATORY INLINE DISPLAY: Include ${linkFreeMedia} directly in your chat response (outside code blocks/backticks) so the ${kind} renders inline.`,
            ...(visionTelemetry ? { visionTelemetry } : {}),
            ...(precisionView ? { precisionView } : {}),
            ...(b64 !== undefined ? { b64Data: b64 } : { b64DataOmitted: true }),
            truncated: false
          });
          remaining = Math.max(0, remaining - 512);
          continue;
        }
        if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw Error('Regular text file <=32 MiB required');
        const data = await fs.readFile(target);
        if (data.includes(0)) throw Error('Binary file; use read_file with path for media/base64');
        let decoded;
        try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw Error('Not UTF-8 text; use read_file with path for media/base64'); }
        if (ext === '.svg' && args.glob === undefined) {
          await recordRecentMedia({ path: filename, filename: target, workspace: wsKey, mimeType: 'image/svg+xml', size: stat.size, dataBuf: data, tool: 'read_files' });
        }
        const lines = decoded.split(/\r?\n/), start = args.start_line ?? 1, end = Math.min(args.end_line ?? lines.length, lines.length);
        const selected = lines.slice(start - 1, end).join('\n'), content = selected.slice(0, Math.min(maxChars, remaining));
        const truncated = content.length < selected.length;
        const last = start <= end ? start + content.split('\n').length - 1 : null;
        files.push({ path: filename, start_line: start, end_line: last, total_lines: lines.length, content, truncated, ...(truncated ? { next_start_line: last } : {}), ...(ext === '.svg' && args.glob === undefined ? { linkFreeMedia: `[LOCAL_MEDIA:image|${filename}]`, displayHint: `Include [LOCAL_MEDIA:image|${filename}] in chat outside code blocks to render SVG inline.` } : {}) });
        remaining -= content.length;
      } catch (error) { files.push({ path: filename, error: error.message }); }
    }
    return { ...text({ files, returned_files: files.length, has_more: discovery.hasMore || remainingPaths.length > 0 || files.some((file) => file.truncated), remaining_paths: remainingPaths, glob_truncated: discovery.hasMore, scan_limited: discovery.scanLimited, ...(discovery.hasMore ? { continuation_hint: 'Read remaining_paths in a batch, then narrow the glob to inspect other directories; repeating this broad glob returns the same matches.' } : {}), limits: { max_files: maxFiles, max_chars: maxChars, max_total_chars: maxTotalChars } }), isError: files.length > 0 && files.every((file) => file.error) };
  };
}

export async function handleBridgeStudioAndMediaHttp({
  pathname,
  req,
  res,
  reqUrl,
  installation,
  getWorkspaces,
  getActiveWorkspace,
  getRoot,
  getSecret = () => '',
  matchesSecret,
  parseStudioViewItems,
  studioViewSig,
  mediaSig,
  isSensitiveInternalMediaPath,
  jailedPath,
  renderStudioViewHtml,
  needsImageWebOptimization,
  getCompressedMediaPreview,
  ensureBrowserPlayableMp4,
  streamMediaResponse
}) {
  const ALLOWED_STUDIO_VENDOR = new Set(['three-studio.bundle.js', 'audacity-waveform-math.js', 'audacity-canvas-painter.js', 'audacity-selector-bar.js', 'audacity-edit-widget.js']);
  if (pathname.startsWith('/vendor/') && ALLOWED_STUDIO_VENDOR.has(pathname.slice(8)) && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      const bundleName = pathname.slice(8);
      const primaryBundle = path.join(installation, 'public', 'vendor', bundleName);
      const fallbackBundle = path.join(installation, 'chrome-extension', 'vendor', bundleName);
      const bundlePath = fsSync.existsSync(primaryBundle) ? primaryBundle : fallbackBundle;
      const st = await fs.stat(bundlePath);
      const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { 'Cache-Control': 'public, max-age=86400', 'ETag': etag, 'Access-Control-Allow-Origin': '*', 'Vary': 'Accept-Encoding' }).end();
        return true;
      }
      const useGz = acceptsGzip(req);
      const cacheKey = `${bundleName}:${st.size}:${Math.trunc(st.mtimeMs)}`;
      let cached = vendorGzipCache.get(cacheKey);
      if (!cached) {
        const raw = await fs.readFile(bundlePath);
        cached = { raw, gz: gzipSync(raw, { level: 6 }) };
        if (vendorGzipCache.size >= 8) vendorGzipCache.delete(vendorGzipCache.keys().next().value);
        vendorGzipCache.set(cacheKey, cached);
      }
      const outBuf = useGz ? cached.gz : cached.raw;
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': outBuf.length,
        ...(useGz ? { 'Content-Encoding': 'gzip' } : {}),
        'Vary': 'Accept-Encoding',
        'ETag': etag,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(req.method === 'HEAD' ? undefined : outBuf);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Vendor bundle not found' }));
    }
    return true;
  }
  const workspaces = getWorkspaces();
  const activeWorkspace = getActiveWorkspace();
  const root = getRoot();
  if ((pathname === '/studio-view' || pathname === '/mobile-gallery') && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store' }).end();
      return true;
    }
    const explicitWs = reqUrl.searchParams.get('ws') || '';
    if (explicitWs && !workspaces[explicitWs] && explicitWs !== activeWorkspace) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: `Unknown workspace: ${explicitWs}` }));
      return true;
    }
    const targetWs = explicitWs || activeWorkspace;
    const wsRoot = (targetWs && workspaces[targetWs]) ? workspaces[targetWs] : root;
    const isAutoGallery = pathname === '/mobile-gallery' || reqUrl.searchParams.get('mode') === 'workspace' || reqUrl.searchParams.get('items') === 'auto';
    const remAddrGallery = String(req.socket?.remoteAddress || '');
    const isDirectLoopbackGallery = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remAddrGallery) && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers['x-real-ip'] && !req.headers['tailscale-user-login'] && !req.headers['x-forwarded-host'];
    const currentSecretVal = typeof getSecret === 'function' ? getSecret() : '';

    let itemsToResolve = [];
    if (isAutoGallery) {
      const querySig = String(reqUrl.searchParams.get('sig') || '').trim().toLowerCase();
      const authedGallery = isDirectLoopbackGallery || verifyStudioGallerySig(currentSecretVal, targetWs, querySig) || matchesSecret(reqUrl.searchParams.get('secret') || '');
      if (!authedGallery) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Invalid or unauthorized mobile-gallery signature' }));
        return true;
      }
      const discovered = await discoverWorkspaceStudioItems(wsRoot, { limit: 48, isSensitiveInternalMediaPath });
      itemsToResolve = discovered.map((d) => ({ kind: 'single', path: d.path }));
    } else {
      const parsed = parseStudioViewItems(reqUrl.searchParams.get('items') || '');
      if (!parsed.canon || !parsed.items.length) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Valid items parameter required' }));
        return true;
      }
      const querySig = String(reqUrl.searchParams.get('sig') || '').trim().toLowerCase();
      const expectedSig = studioViewSig(parsed.canon, targetWs);
      const sigValid = /^[a-f0-9]{32}$/.test(querySig) && timingSafeEqual(Buffer.from(querySig), Buffer.from(expectedSig));
      if (!sigValid && !isDirectLoopbackGallery) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Invalid or unauthorized studio-view signature' }));
        return true;
      }
      itemsToResolve = parsed.items;
    }

    const resolvedItems = [];
    const buildSignedMediaHref = (rel) => {
      const s = mediaSig(rel, targetWs);
      const p = rel.split('/').map(encodeURIComponent).join('/');
      return `/media/${p}?sig=${s}&ws=${encodeURIComponent(targetWs)}&svcache=1`;
    };
    const forceDoc = reqUrl.searchParams.get('doc') === '1';
    for (const it of itemsToResolve) {
      if (it.kind === 'compare') {
        if (isSensitiveInternalMediaPath(it.before) || isSensitiveInternalMediaPath(it.after)) continue;
        try {
          const fA = await jailedPath(wsRoot, it.before); const stA = await fs.stat(fA);
          const fB = await jailedPath(wsRoot, it.after); const stB = await fs.stat(fB);
          if (!stA.isFile() || !stB.isFile()) continue;
          const beforeHref = buildSignedMediaHref(it.before);
          const afterHref = buildSignedMediaHref(it.after);
          const bName = path.posix.basename(it.before);
          const aName = path.posix.basename(it.after);
          resolvedItems.push({ kind: 'compare', before: it.before, after: it.after, beforeLabel: bName, afterLabel: aName, label: `${bName} vs ${aName}`, beforeUrl: `${beforeHref}&full=1`, afterUrl: `${afterHref}&full=1`, beforePreviewUrl: `${beforeHref}&preview=1&maxDim=1280`, afterPreviewUrl: `${afterHref}&preview=1&maxDim=1280`, beforeHqUrl: `${beforeHref}&hq=1`, afterHqUrl: `${afterHref}&hq=1`, beforeFullUrl: `${beforeHref}&full=1`, afterFullUrl: `${afterHref}&full=1`, thumbUrl: `${afterHref}&preview=1&maxDim=360`, downloadUrl: `${afterHref}&download=1` });
        } catch {}
      } else {
        if (isSensitiveInternalMediaPath(it.path)) continue;
        try {
          const f = await jailedPath(wsRoot, it.path); const st = await fs.stat(f);
          if (!st.isFile()) continue;
          const ext = path.extname(f).toLowerCase();
          const href = buildSignedMediaHref(it.path);
          const fName = path.posix.basename(it.path);
          const itemKind = classifyStudioItemKind(it.path, { forceDocument: forceDoc });
          const isRasterImg = itemKind === 'image' && ext !== '.svg';
          resolvedItems.push({
            kind: itemKind,
            ext,
            path: it.path,
            label: fName,
            size: st.size,
            url: `${href}&full=1`,
            previewUrl: isRasterImg ? `${href}&preview=1&maxDim=1280` : '',
            hqUrl: isRasterImg ? `${href}&hq=1` : '',
            fullUrl: `${href}&full=1`,
            thumbUrl: isRasterImg ? `${href}&preview=1&maxDim=360` : '',
            downloadUrl: `${href}&download=1`
          });
        } catch {}
      }
    }
    if (!resolvedItems.length && !isAutoGallery) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Requested studio media items not found in workspace' }));
      return true;
    }
    if (reqUrl.searchParams.get('format') === 'json') {
      const bodyJson = JSON.stringify({ ok: true, workspace: targetWs, count: resolvedItems.length, items: resolvedItems });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : bodyJson);
      return true;
    }
    const annotSig = currentSecretVal ? studioAnnotateSig(currentSecretVal, targetWs) : '';
    const htmlBody = renderStudioViewHtml({ wsName: targetWs, resolvedItems, studioSig: annotSig });
    const rawHtmlBuf = Buffer.from(htmlBody, 'utf8');
    const gzHtml = acceptsGzip(req) ? gzipSync(rawHtmlBuf, { level: 6 }) : null;
    const outHtml = gzHtml || rawHtmlBuf;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': outHtml.length,
      ...(gzHtml ? { 'Content-Encoding': 'gzip' } : {}),
      'Vary': 'Accept-Encoding',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob: data:; connect-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'"
    });
    res.end(req.method === 'HEAD' ? undefined : outHtml);
    return true;
  }
  if (pathname.startsWith('/media/')) {
    let targetPath;
    try { targetPath = decodeURIComponent(pathname.slice('/media/'.length)); }
    catch { res.writeHead(400, { 'Cache-Control': 'no-store' }).end(); return true; }
    let mediaAuth = false;
    const slash = targetPath.indexOf('/');
    if (slash > 0) {
      const prefixToken = targetPath.slice(0, slash);
      if (matchesSecret(prefixToken)) { mediaAuth = true; targetPath = targetPath.slice(slash + 1); }
      else {
        const expectedSig = mediaSig(targetPath.slice(slash + 1));
        if (Buffer.byteLength(prefixToken) === Buffer.byteLength(expectedSig) && timingSafeEqual(Buffer.from(prefixToken), Buffer.from(expectedSig))) { mediaAuth = true; targetPath = targetPath.slice(slash + 1); }
      }
    }
    if (isSensitiveInternalMediaPath(targetPath)) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Protected internal path denied on media endpoint' }));
      return true;
    }
    const querySig = reqUrl.searchParams.get('sig');
    const explicitWsParam = reqUrl.searchParams.get('ws');
    if (explicitWsParam && !workspaces[explicitWsParam] && explicitWsParam !== activeWorkspace) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true' }).end(JSON.stringify({ error: `Unknown workspace: ${explicitWsParam}` }));
      return true;
    }
    const requestedWs = explicitWsParam || activeWorkspace;
    const mediaRoot = (requestedWs && workspaces[requestedWs]) ? workspaces[requestedWs] : root;
    if (!mediaAuth && typeof querySig === 'string' && /^[a-f0-9]{32}$/i.test(querySig)) {
      const cleanSig = querySig.toLowerCase();
      const expectedWsSig = mediaSig(targetPath, requestedWs);
      if (timingSafeEqual(Buffer.from(cleanSig), Buffer.from(expectedWsSig))) mediaAuth = true;
      else if (!explicitWsParam) {
        const expectedLegacySig = mediaSig(targetPath, activeWorkspace);
        if (timingSafeEqual(Buffer.from(cleanSig), Buffer.from(expectedLegacySig))) mediaAuth = true;
      }
    }
    if (!mediaAuth && matchesSecret(reqUrl.searchParams.get('secret') || reqUrl.searchParams.get('token') || reqUrl.searchParams.get('key'))) mediaAuth = true;
    const authHeader = req.headers.authorization ?? '';
    if (!mediaAuth && authHeader.startsWith('Bearer ') && matchesSecret(authHeader.slice(7))) mediaAuth = true;
    if (!mediaAuth && matchesSecret(req.headers['x-api-key'])) mediaAuth = true;
    if (!mediaAuth && matchesSecret(req.headers['x-bridge-secret'])) mediaAuth = true;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, X-Bridge-Secret, X-MCP-Extension, Range', 'Access-Control-Allow-Private-Network': 'true', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Max-Age': '86400' }).end();
      return true;
    }
    const remAddr = String(req.socket?.remoteAddress || '');
    const isLoopbackSock = (remAddr === '127.0.0.1' || remAddr === '::1' || remAddr === '::ffff:127.0.0.1') && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers['x-real-ip'] && !req.headers['tailscale-user-login'] && !req.headers['x-forwarded-host'];
    if (!mediaAuth && isLoopbackSock && (req.headers['x-mcp-extension'] === '1' || String(req.headers.origin || '').startsWith('chrome-extension://'))) mediaAuth = true;
    if (!mediaAuth && isLoopbackSock && !querySig && (req.headers.origin === 'https://gemini.google.com' || req.headers['sec-fetch-site'] === 'cross-site' || req.headers['sec-fetch-mode'] === 'navigate')) mediaAuth = true;

    if (!mediaAuth) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true' }).end(JSON.stringify({ error: 'Unauthorized media request' }));
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Allow': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Origin': '*' }).end();
      return true;
    }
    try {
      const candidateRoots = [mediaRoot].filter(Boolean);
      let filename = null, stat = null, lastErr = null;
      for (const candRoot of candidateRoots) {
        try {
          const candFile = await jailedPath(candRoot, targetPath);
          const candStat = await fs.stat(candFile);
          if (candStat.isFile()) { filename = candFile; stat = candStat; break; }
        } catch (e) { lastErr = e; }
      }
      if (!filename || !stat) {
        if (lastErr) throw lastErr;
        filename = await jailedPath(mediaRoot, targetPath);
        stat = await fs.stat(filename);
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      const rawQualParam = String(reqUrl.searchParams.get('quality') || '').trim().toLowerCase();
      const wantFullMedia = reqUrl.searchParams.get('full') === '1' || reqUrl.searchParams.get('raw') === '1' || reqUrl.searchParams.get('preview') === '0' || reqUrl.searchParams.get('download') === '1' || ['full', 'raw', 'original', 'lossless'].includes(rawQualParam);
      const wantHqMedia = !wantFullMedia && (reqUrl.searchParams.get('hq') === '1' || reqUrl.searchParams.get('hd') === '1' || ['hq', 'hd', 'high', 'uhd', '4k'].includes(rawQualParam));
      const reqMaxDim = Math.max(0, Math.min(8192, Number(reqUrl.searchParams.get('maxDim') || 0) || 0));
      const previewOpts = { quality: wantHqMedia ? 'hq' : 'standard', maxDim: reqMaxDim || undefined };
      if (reqUrl.searchParams.get('format') === 'json' && stat.isFile()) {
        const ext = path.extname(filename).toLowerCase();
        const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg' };
        const mime = mimeMap[ext] || 'application/octet-stream';
        const wantPreview = !wantFullMedia && (wantHqMedia || reqMaxDim > 0 || reqUrl.searchParams.get('preview') === '1' || ((mime.startsWith('image/') && needsImageWebOptimization(filename, stat, mime, previewOpts)) || (mime.startsWith('video/') && stat.size > 2560 * 1024)));
        if (wantPreview && (mime.startsWith('image/') || mime.startsWith('video/'))) {
          const prev = await getCompressedMediaPreview(filename, stat, mime, previewOpts);
          if (prev && prev.base64) {
            const pMime = prev.previewMime || mime;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'Cross-Origin-Resource-Policy': 'cross-origin' });
            res.end(JSON.stringify({ ok: true, path: targetPath, mimeType: pMime, originalMimeType: mime, mediaQuality: prev.previewCompressed ? (wantHqMedia ? 'hq' : 'preview') : 'full', previewCompressed: Boolean(prev.previewCompressed), width: prev.width || undefined, height: prev.height || undefined, originalWidth: prev.originalWidth || undefined, originalHeight: prev.originalHeight || undefined, size: stat.size, originalSize: stat.size, previewSize: prev.buffer ? prev.buffer.length : stat.size, dataUri: `data:${pMime};base64,${prev.base64}` }));
            return true;
          }
        }
        const buf = await fs.readFile(filename);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'Cross-Origin-Resource-Policy': 'cross-origin' });
        res.end(JSON.stringify({ ok: true, path: targetPath, mimeType: mime, mediaQuality: 'full', previewCompressed: false, size: stat.size, originalSize: stat.size, dataUri: `data:${mime};base64,${buf.toString('base64')}` }));
        return true;
      }
      if (!stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Media not found' }));
        return true;
      }
      const ext = path.extname(filename).toLowerCase();
      const mediaMimes = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
        '.gif': 'image/gif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
        '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
        '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.obj': 'text/plain; charset=utf-8',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
        '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/ogg',
        '.pdf': 'application/pdf',
        '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8',
        '.csv': 'text/csv; charset=utf-8', '.tsv': 'text/tab-separated-values; charset=utf-8',
        '.json': 'application/json; charset=utf-8', '.jsonl': 'application/x-ndjson; charset=utf-8',
        '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.yaml': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8', '.toml': 'text/plain; charset=utf-8',
        '.xml': 'application/xml; charset=utf-8', '.py': 'text/plain; charset=utf-8',
        '.mjs': 'text/plain; charset=utf-8', '.js': 'text/plain; charset=utf-8', '.ts': 'text/plain; charset=utf-8',
        '.tsx': 'text/plain; charset=utf-8', '.jsx': 'text/plain; charset=utf-8', '.go': 'text/plain; charset=utf-8',
        '.rs': 'text/plain; charset=utf-8', '.sql': 'text/plain; charset=utf-8', '.sh': 'text/plain; charset=utf-8',
        '.ps1': 'text/plain; charset=utf-8', '.tex': 'text/plain; charset=utf-8'
      };
      const contentType = mediaMimes[ext] || 'application/octet-stream';
      const allowStudioPrivateCache = reqUrl.searchParams.get('svcache') === '1' && Boolean(querySig);
      const mediaCacheControl = allowStudioPrivateCache ? 'private, max-age=3600, stale-while-revalidate=86400' : 'private, no-store';
      const variantKey = wantFullMedia ? 'full' : (wantHqMedia ? `hq${reqMaxDim || ''}` : (reqMaxDim ? `dim${reqMaxDim}` : (reqUrl.searchParams.get('preview') === '1' ? 'prev' : 'raw')));
      const mediaEtag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}-${variantKey}"`;
      if (allowStudioPrivateCache && !req.headers.range && req.headers['if-none-match'] === mediaEtag) {
        res.writeHead(304, {
          'Cache-Control': mediaCacheControl,
          'ETag': mediaEtag,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true',
          'Cross-Origin-Resource-Policy': 'cross-origin'
        }).end();
        return true;
      }
      const isRemoteOrPeerHop = !isLoopbackSock || Boolean(req.headers['x-dibridge-media-hop']);
      const wantAutoRemotePreview = isRemoteOrPeerHop && !wantFullMedia && !req.headers.range && ((contentType.startsWith('image/') && stat.size > 10 * 1024 * 1024) || (contentType.startsWith('video/') && stat.size > 2560 * 1024));
      if (!wantFullMedia && (wantHqMedia || reqMaxDim > 0 || reqUrl.searchParams.get('preview') === '1' || wantAutoRemotePreview) && (contentType.startsWith('image/') || contentType.startsWith('video/'))) {
        const prev = await getCompressedMediaPreview(filename, stat, contentType, previewOpts);
        if (prev && prev.buffer) {
          const pMime = prev.previewMime || contentType;
          const mQual = prev.previewCompressed ? (wantHqMedia ? 'hq' : 'preview') : 'full';
          res.writeHead(200, {
            'Content-Type': pMime,
            'Content-Length': prev.buffer.length,
            'Cache-Control': mediaCacheControl,
            ...(allowStudioPrivateCache ? { 'ETag': mediaEtag } : {}),
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true',
            'Access-Control-Expose-Headers': 'X-MCP-Preview-Compressed, X-MCP-Original-Size, X-MCP-Image-Width, X-MCP-Image-Height, X-MCP-Original-Width, X-MCP-Original-Height, X-MCP-Media-Quality',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'X-MCP-Preview-Compressed': prev.previewCompressed ? '1' : '0',
            'X-MCP-Media-Quality': mQual,
            'X-MCP-Original-Size': String(stat.size),
            ...(prev.width ? { 'X-MCP-Image-Width': String(prev.width), 'X-MCP-Image-Height': String(prev.height || 0) } : {}),
            ...(prev.originalWidth ? { 'X-MCP-Original-Width': String(prev.originalWidth), 'X-MCP-Original-Height': String(prev.originalHeight || 0) } : {})
          });
          res.end(req.method === 'HEAD' ? undefined : prev.buffer);
          return true;
        }
      }
      if (contentType.startsWith('image/')) {
        res.setHeader('Access-Control-Expose-Headers', 'X-MCP-Preview-Compressed, X-MCP-Original-Size, X-MCP-Media-Quality');
        res.setHeader('X-MCP-Preview-Compressed', '0');
        res.setHeader('X-MCP-Media-Quality', 'full');
        res.setHeader('X-MCP-Original-Size', String(stat.size));
      }
      let streamFile = filename, streamStat = stat, streamMime = contentType;
      if (reqUrl.searchParams.get('download') !== '1' && ext === '.mp4') {
        const playable = await ensureBrowserPlayableMp4(filename, stat, contentType, { cacheDir: path.join(mediaRoot || root, '.agents', 'cache', 'media') });
        streamFile = playable.filename;
        streamStat = playable.stat;
        streamMime = playable.mime || contentType;
      }
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', streamMime);
      res.setHeader('Cache-Control', mediaCacheControl);
      if (allowStudioPrivateCache) res.setHeader('ETag', mediaEtag);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (ext === '.pdf' && reqUrl.searchParams.get('download') !== '1') {
        res.setHeader('Content-Disposition', `inline; filename="${path.basename(filename).replace(/"/g, '')}"`);
      }
      if (ext === '.svg') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
      if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': streamStat.size }).end(); return true; }
      await streamMediaResponse({
        filename: streamFile,
        size: streamStat.size,
        rangeHeader: req.headers.range,
        res,
        onNotFound: () => res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Media file not found' }))
      });
      return true;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'Media file not found' }));
      return true;
    }
  }
  return false;
}
