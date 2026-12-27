import path from 'node:path';
import { promises as fs } from 'node:fs';
import { prewarmSubagentPool, manageHarnessSkills, buildContextPack } from '../ide/ide-tools.mjs';
import { parseTaskPlanProgress, evaluateQualityGate } from '../eval/engagement-metrics.mjs';
import { searchFixLedger } from '../memory/fix-ledger.mjs';
import { prewarmMeshPeer } from '../mesh/mesh-scheduler.mjs';
import { getPeerProgressDigest, resolveSessionActorId } from '../memory/shared-progress.mjs';
import { ensureAmbientWatcher } from '../memory/ambient-delta.mjs';
import { getSwitchyardTierCatalog, getStageHold, loadRoutingStats, summarizeRoutingStats } from '../mesh/switchyard-router.mjs';
import { jailedPath } from './bridge-fs.mjs';
import { text } from './bridge-schemas.mjs';
import { readContinuationBrief } from '../mesh/long-task-continuity.mjs';
import { ALWAYS_ON_SMART_PLANNER_META, evaluateSmartPlannerSuggestion } from '../mesh/smart-planner-catalog.mjs';

export async function executeWorkspaceBootstrap({
  args,
  entry,
  callRoot,
  callCtx,
  sessionKey,
  sessionBootstrapped,
  triggerPeerCoordSync,
  getMemory,
  checkpoint,
  getXerjProvider,
  idemJournal,
  home,
  executionMode,
  workspaceStatus,
  nativeJobs,
  jobRecord,
  getEconomizer,
  getTools,
  getSessionSignals,
  buildAgentInstructions,
  resetSessionContextBudget
}) {
  if (!process.env.NODE_TEST_CONTEXT) prewarmMeshPeer();
  if (typeof resetSessionContextBudget === 'function') resetSessionContextBudget();
  const bootActor = resolveSessionActorId(args.actor, sessionKey, 'cloud');
  sessionBootstrapped.add(`${path.resolve(callRoot)}::${bootActor}`);
  sessionBootstrapped.add(`${path.resolve(callRoot)}::cloud`);
  const isCompactBoot = args.compact === true;
  const peerCoordPromise = isCompactBoot
    ? (void triggerPeerCoordSync(callRoot, entry.workspace, Boolean(callCtx?.isPeerSync)), Promise.resolve(null))
    : Promise.race([
        triggerPeerCoordSync(callRoot, entry.workspace, Boolean(callCtx?.isPeerSync)),
        new Promise((resolve) => setTimeout(() => resolve(null), 250))
      ]);
  const [peerCoordSync, mem, cpInitial, plan, peerDigestInitial, ambientWorkspace, subagentPool, bootCatalog] = await Promise.all([
    peerCoordPromise,
    getMemory(callRoot),
    checkpoint({ action: 'load' }, callRoot, { skipApproval: true }),
    fs.readFile(await jailedPath(callRoot, 'TASK_PLAN.md'), 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return '';
      throw e;
    }),
    getPeerProgressDigest({ root: callRoot, viewerActor: bootActor }).catch(() => ({ active: false, peerDigest: null })),
    ensureAmbientWatcher(callRoot),
    prewarmSubagentPool({ root: callRoot, dshHome: home }),
    manageHarnessSkills({ root: callRoot, action: 'catalog', harness: 'mcp-library', sessionId: sessionKey })
  ]);
  const [cp, peerDigestBase] = peerCoordSync?.ok
    ? await Promise.all([
        checkpoint({ action: 'load' }, callRoot, { skipApproval: true }),
        getPeerProgressDigest({ root: callRoot, viewerActor: bootActor }).catch(() => peerDigestInitial)
      ])
    : [cpInitial, peerDigestInitial];
  const [brief, hb, continuationBrief] = await Promise.all([
    mem.buildBrief(isCompactBoot ? { workspace: entry.workspace, compact: true } : undefined),
    mem.getHandbrake({ workspace: entry.workspace }),
    readContinuationBrief(callRoot, jailedPath)
  ]);
  const liveJobsForRoot = [...nativeJobs.values()]
    .filter((j) => j.root === callRoot && (j.status === 'running' || j.status === 'interrupted'))
    .slice(-8)
    .map((j) => {
      const { output: _out, ...meta } = jobRecord(j);
      return meta;
    });
  if (brief?.pdca?.cycle?.touchedFiles?.length > 12) {
    brief.pdca = { ...brief.pdca, cycle: { ...brief.pdca.cycle, touchedFiles: brief.pdca.cycle.touchedFiles.slice(-12) } };
  }
  const parsedBootstrapPlan = parseTaskPlanProgress(plan);
  const bootstrapGate = evaluateQualityGate({ goal: brief.activeGoal, planProgress: parsedBootstrapPlan, pdca: brief.pdca });
  const bootQuery =
    typeof args.context_pack === 'string' && args.context_pack.trim()
      ? args.context_pack.trim()
      : typeof args.query === 'string' && args.query.trim()
        ? args.query.trim()
        : '';
  const bootContextPack = bootQuery
    ? await buildContextPack({
        root: callRoot,
        target: bootQuery,
        tokenBudget: args.tokenBudget ?? 12000,
        jailedPath,
        xerjProvider: getXerjProvider(callRoot),
        ledgerFn: (q, o) => searchFixLedger(q, o),
        memoryEngine: mem
      })
    : undefined;
  const recoveredOutcome =
    typeof args.recoverKey === 'string' && args.recoverKey.trim() ? idemJournal.get(args.recoverKey.trim()) : undefined;
  const sharedProgress = { ...peerDigestBase, viewerActor: bootActor, ...(peerCoordSync?.ok ? { peerSync: peerCoordSync } : {}) };
  const suggestedForConversation = evaluateSmartPlannerSuggestion({
    query: bootQuery,
    workspace: entry.workspace,
    toolName: 'workspace_bootstrap',
    activeGoal: brief.activeGoal ?? cp?.goal ?? '',
    activeSkills: bootCatalog.activeSkills,
    canonicalNames: bootCatalog.skills.map((s) => s.name)
  });
  const skillLibrary = {
    universalSharedLibrary: true,
    alwaysOnRouter: ALWAYS_ON_SMART_PLANNER_META,
    canonicalSkillsCount: bootCatalog.totalCanonical,
    sessionId: sessionKey,
    sessionActiveSkills: bootCatalog.activeSkills,
    suggestedForConversation,
    availableSkills: bootCatalog.skills.map((s) => s.name),
    usage:
      'smart-planner v3.1 is auto-loaded on every session and modulates focal skills per conversation phase. Activate suggested skills via harness_skills({ action: "load", skills: [...] }) or batch_action({ searches: [{ skill: "load:<name>" }] })'
  };
  const slimBootPdca = brief.pdca
    ? {
        revision: brief.pdca.revision,
        executionMode: brief.pdca.executionMode,
        goal: brief.pdca.goal,
        phase: brief.pdca.cycle?.phase ?? null,
        score: brief.pdca.cycle?.checkResults?.score ?? null
      }
    : null;
  return text(
    isCompactBoot
      ? {
          workspace: entry.workspace,
          root: callRoot,
          compact: true,
          executionMode: brief.executionMode ?? executionMode,
          workspaces: workspaceStatus(),
          activeGoal: brief.activeGoal ?? cp?.goal ?? null,
          pdca: slimBootPdca,
          qualityGate: { score: bootstrapGate.score, grade: bootstrapGate.grade, passed: bootstrapGate.passed },
          checkpoint: cp,
          ...(continuationBrief ? { continuationBrief } : {}),
          ...(liveJobsForRoot.length ? { activeOrInterruptedJobs: liveJobsForRoot } : {}),
          sharedProgress,
          ambientWorkspace,
          subagentPool,
          skillLibrary,
          ...(recoveredOutcome !== undefined ? { recoveredOutcome } : {}),
          ...(bootContextPack ? { contextPack: bootContextPack } : {}),
          taskPlan: plan.slice(0, 2000),
          superTurnProtocol: {
            maxCallsPerTurn: 3,
            call1: 'batch_action({ searches: [...], reads: { paths: [...], start_line, end_line }, plan: "..." })',
            call2Fast: 'batch_action({ edits: [...], dsh_exec: {...}, checkpoint: {...}, follow_up: {...} })',
            turnBoundary: 'Execute continuously to completion using batch_action; only pause for critical irreversible decisions'
          }
        }
      : {
          workspace: entry.workspace,
          root: callRoot,
          executionMode: brief.executionMode ?? executionMode,
          workspaces: workspaceStatus(),
          memoryBrief: brief,
          sharedProgress,
          ambientWorkspace,
          subagentPool,
          skillLibrary,
          handbrake: hb.handbrake,
          dailyLogFile: hb.logFile,
          pdca: slimBootPdca,
          qualityGate: bootstrapGate,
          checkpoint: cp,
          ...(continuationBrief ? { continuationBrief } : {}),
          recoverableOutcomes: {
            idempotency: idemJournal.recent ? idemJournal.recent(10) : [],
            recentJobs: [...nativeJobs.values()]
              .slice(-10)
              .reverse()
              .map((item) => {
                const { output, ...meta } = jobRecord(item);
                return {
                  ...meta,
                  ...(output
                    ? {
                        exitCode: output.exitCode ?? null,
                        stdoutTail: String(output.stdout ?? '').slice(-300),
                        stderrTail: String(output.stderr ?? item.error ?? '').slice(-300)
                      }
                    : {})
                };
              })
          },
          ...(recoveredOutcome !== undefined ? { recoveredOutcome } : {}),
          ...(bootContextPack ? { contextPack: bootContextPack } : {}),
          taskPlan: plan.slice(0, 8000),
          economizer: getEconomizer(callRoot).getStatus({ currentTools: await getTools({ profile: 'cloud', includePruned: true }) }),
          switchyardRouting: {
            tiers: getSwitchyardTierCatalog(),
            activeHold: getStageHold(sessionKey),
            sessionSignals: getSessionSignals(sessionKey),
            stats: summarizeRoutingStats(await loadRoutingStats(callRoot))
          },
          oneShotPdcaProtocol: {
            executionMode: brief.executionMode ?? executionMode,
            plan: '1. PLAN: Define Clear Goal, High-Standard Quality Gates (minScore>=90), and WBS Milestones via batch_action({ pdca: { phase: "plan", goal, qualityStandard, wbs }, plan })',
            do: '2. DO: Execute surgical edits, file writes, or Tier-2 subagent_exec (Antigravity/Codex) with rollbackOnFailure & enforceStructuralGuard',
            check: '3. CHECK: Run deterministic verification chains (dsh_exec / dsh_exec_chain / verify_artifact) and evaluate the 100-point Quality Gate scorecard',
            act: '4. ACT: If Quality Gate >= minScore and all tests pass, standardize_and_complete; if any gap remains, iterate_next_cycle automatically until High Standard is met'
          },
          superTurnProtocol: {
            maxCallsPerTurn: 3,
            call1: 'batch_action({ searches: [...], reads: { paths: [...], start_line, end_line }, plan: "..." })',
            call2Fast: 'batch_action({ edits: [...], dsh_exec: {...}, checkpoint: {...}, follow_up: {...} })',
            call2Heavy: 'subagent_exec({ agent: "antigravity" | "codex", prompt: "...", files: [...] }) + batch_action({ checkpoint, follow_up })',
            turnBoundary: 'Execute continuously to completion using batch_action; only pause for critical irreversible decisions'
          },
          instructions: buildAgentInstructions(brief, entry.workspace, callRoot)
        }
  );
}
