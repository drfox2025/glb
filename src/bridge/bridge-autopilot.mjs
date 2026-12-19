import fsSync from 'node:fs';
import path from 'node:path';

export function createBridgeAutopilotSubsystem({
  now,
  getServerName,
  publish,
  pruneAutopilotTabs,
  autopilotTabs,
  nativeJobs,
  liveNativeJobs,
  getFollowUps,
  nativeProcesses,
  tasks,
  getActiveWorkspace,
  recentMedia,
  getPeerWorkspaceRoots,
  getWorkspaces,
  installation,
  scheduler,
  getBrowserCleanseState,
  streamId,
  getTelemetrySnap,
  getConversationState = null
}) {
  let autopilotNudge = { ok: true, seq: 0, nudgeId: 0, requestedAt: 0, reason: '', prompt: 'Proceed' };
  const autopilotOutbox = [];

  function nudgeAutopilot({ reason = 'Dashboard force proceed', prompt = 'Proceed', jobReceipt = null, workspace = '', conversationId = '', originConvVerified = false, targetConnector = '' } = {}) {
    const serverName = getServerName();
    if (typeof reason !== 'string' || reason.length > 500) throw Error('Invalid nudge reason');
    if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > 8000)) throw Error('Invalid nudge prompt');
    const cleanPrompt = (typeof prompt === 'string' && prompt.trim()) ? prompt.trim() : 'Proceed';
    const nextSeq = autopilotNudge.seq + 1;
    const targetWs = (typeof workspace === 'string' && workspace.trim()) ? workspace.trim() : (typeof jobReceipt?.workspace === 'string' ? jobReceipt.workspace.trim() : '');
    const targetConv = (typeof conversationId === 'string' && conversationId.trim()) ? conversationId.trim() : (typeof jobReceipt?.originConvId === 'string' ? jobReceipt.originConvId.trim() : '');
    const isConvVerified = Boolean(targetConv && (originConvVerified || jobReceipt?.originConvVerified));
    const targetConn = (typeof targetConnector === 'string' && targetConnector.trim()) ? targetConnector.trim() : serverName;
    const item = {
      ok: true,
      seq: nextSeq,
      nudgeId: nextSeq,
      requestedAt: now(),
      reason: reason.trim() || 'Dashboard force proceed',
      prompt: cleanPrompt,
      serverName,
      targetConnector: targetConn,
      ...(targetWs ? { targetWorkspace: targetWs } : {}),
      ...(targetConv ? { targetConversationId: targetConv } : {}),
      ...(isConvVerified ? { originConvVerified: true } : {}),
      claimedBy: null,
      claimedAt: 0,
      ...(jobReceipt ? { jobReceipt } : {})
    };
    autopilotNudge = item;
    autopilotOutbox.push(item);
    while (autopilotOutbox.length > 32) autopilotOutbox.shift();
    publish('autopilot_nudged', {
      summary: `Auto-Pilot remote nudge #${autopilotNudge.seq}: ${autopilotNudge.reason}`,
      seq: autopilotNudge.seq,
      nudgeId: autopilotNudge.nudgeId,
      prompt: cleanPrompt.slice(0, 240),
      serverName,
      targetWorkspace: targetWs || null,
      targetConversationId: targetConv || null
    });
    return { ...autopilotNudge };
  }

  function ackAutopilotNudge({ nudgeId, conversationId = '', tabId = '' } = {}) {
    const id = Number(nudgeId) || 0;
    if (id <= 0) return { ok: false, claimed: false, reason: 'invalid_nudge_id' };
    const item = autopilotOutbox.find((n) => n.nudgeId === id) || (autopilotNudge.nudgeId === id ? autopilotNudge : null);
    if (!item) return { ok: false, claimed: false, reason: 'not_found' };
    const convClean = typeof conversationId === 'string' ? conversationId.trim().slice(0, 128) : '';
    const tabClean = typeof tabId === 'string' ? tabId.trim().slice(0, 128) : '';
    const claimer = (convClean && convClean !== 'root') ? convClean : (tabClean || 'anon');
    if (item.targetConversationId && (!convClean || convClean === 'root' || item.targetConversationId !== convClean)) {
      return { ok: true, claimed: false, reason: 'wrong_conversation', targetConversationId: item.targetConversationId };
    }
    if (item.claimedBy && item.claimedBy !== claimer) {
      return { ok: true, claimed: false, reason: 'already_claimed', claimedBy: item.claimedBy };
    }
    item.claimedBy = claimer;
    item.claimedAt = now();
    return { ok: true, claimed: true, nudgeId: item.nudgeId, claimedBy: claimer };
  }

  function getAutopilotNudge({ sinceMediaId = 0, workspace = '', localOnly = false, omitDataUri = false, convId = '', tabId = '', generating = false, connectors = '', tabWs = '', tabUrl = '', ownedJobs = '', account = '', title = '', allowWait = false, allowClicks = 0, chromeTabId = null, chromeWinId = null, placement = '' } = {}) {
    const serverName = getServerName();
    const activeWorkspace = getActiveWorkspace();
    const workspaces = getWorkspaces();
    const cleanConv = String(convId || '').trim().slice(0, 128);
    const cleanTabId = String(tabId || '').trim().slice(0, 128);
    const cleanTabWs = String(tabWs || workspace || '').trim().slice(0, 64);
    const cleanConnsStr = String(connectors || '').trim().slice(0, 128);
    const cleanConnList = cleanConnsStr ? cleanConnsStr.split(/[+,;|]/).map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
    const cleanOwnedJobs = (typeof ownedJobs === 'string' && ownedJobs) ? ownedJobs.split(',').map((s) => s.trim()).filter((s) => /^[0-9a-f-]{8,64}$/i.test(s)).slice(0, 24) : [];
    if (!localOnly && (cleanConv || cleanTabId)) {
      pruneAutopilotTabs();
      const key = String(cleanTabId || cleanConv).slice(0, 128);
      const prevTab = autopilotTabs.get(key);
      const cleanTabUrl = (typeof tabUrl === 'string' && /^https:\/\/gemini\.google\.com\//i.test(tabUrl.trim())) ? tabUrl.trim().slice(0, 260) : (prevTab?.tabUrl || '');
      const cleanAccount = String(account || '').trim().slice(0, 96) || (prevTab?.account || '');
      const cleanTitle = String(title || '').trim().slice(0, 120) || (prevTab?.title || '');
      const cleanPlacement = String(placement || '').trim().slice(0, 32) || (prevTab?.placement || 'main_screen');
      autopilotTabs.set(key, {
        convId: cleanConv,
        tabId: cleanTabId,
        workspace: cleanTabWs,
        generating: Boolean(generating),
        connectors: cleanConnsStr,
        tabUrl: cleanTabUrl,
        account: cleanAccount,
        title: cleanTitle,
        allowWait: Boolean(allowWait),
        allowClicks: Math.max(Number(prevTab?.allowClicks || 0), Number(allowClicks || 0)),
        chromeTabId: Number.isFinite(Number(chromeTabId)) && Number(chromeTabId) > 0 ? Number(chromeTabId) : (prevTab?.chromeTabId || null),
        chromeWinId: Number.isFinite(Number(chromeWinId)) && Number(chromeWinId) > 0 ? Number(chromeWinId) : (prevTab?.chromeWinId || null),
        placement: cleanPlacement,
        seenAt: now()
      });
      if (cleanConv && cleanConv !== 'root' && cleanOwnedJobs.length) {
        for (const rawJid of cleanOwnedJobs) {
          const jLow = rawJid.toLowerCase();
          for (const jb of nativeJobs.values()) {
            if (jb.jobId.toLowerCase() === jLow || (jLow.length === 8 && jb.jobId.toLowerCase().startsWith(jLow + '-'))) {
              jb.originConvId = cleanConv;
              jb.originConvVerified = true;
            }
          }
          for (const outItem of autopilotOutbox) {
            const oj = String(outItem?.jobReceipt?.jobId || '').toLowerCase();
            if (oj && (oj === jLow || (jLow.length === 8 && oj.startsWith(jLow + '-')))) {
              outItem.targetConversationId = cleanConv;
              outItem.originConvVerified = true;
              outItem.jobReceipt.originConvId = cleanConv;
              outItem.jobReceipt.originConvVerified = true;
            }
          }
        }
      }
    }
    let effectiveNudge = autopilotNudge;
    if (!localOnly && cleanConv && cleanConv !== 'root' && autopilotOutbox.length > 0) {
      const claimer = cleanConv;
      for (let idx = autopilotOutbox.length - 1; idx >= 0; idx--) {
        const cand = autopilotOutbox[idx];
        if (cand.claimedBy && cand.claimedBy !== claimer) continue;
        if (cleanConnList.length && cand.targetConnector && !cleanConnList.includes(String(cand.targetConnector).toLowerCase())) continue;
        const candJobId = String(cand.jobReceipt?.jobId || '').toLowerCase();
        const ownsCandJob = candJobId && cleanOwnedJobs.some((j) => {
          const jl = j.toLowerCase();
          return jl === candJobId || (jl.length === 8 && candJobId.startsWith(jl + '-'));
        });
        if (!ownsCandJob) {
          if (cand.targetConversationId && cand.targetConversationId !== cleanConv) continue;
          const cWs = String(cand.targetWorkspace || cand.jobReceipt?.workspace || '').trim().toLowerCase();
          if (cleanTabWs && cWs && cWs !== 'mcp' && cWs !== 'custom' && cleanTabWs.toLowerCase() !== cWs) continue;
        }
        effectiveNudge = cand;
        break;
      }
    }
    const liveJobs = liveNativeJobs();
    const activeFu = getFollowUps().filter((f) => ['active', 'overdue'].includes(f.status)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0] || null;
    const hasRunningJobs = liveJobs.length > 0 || nativeProcesses.size > 0 || [...tasks.values()].some((t) => t.status === 'running');
    const runningJobWorkspaces = [...new Set(liveJobs.map((j) => j.workspace || activeWorkspace).filter(Boolean))];
    const runningJobConvIds = [...new Set(liveJobs.map((j) => j.originConvId).filter(Boolean))];
    const runningJobIds = liveJobs.map((j) => j.jobId).slice(0, 16);
    const basePool = localOnly ? recentMedia.filter((m) => !m.peerNode) : recentMedia;
    const sourceMedia = workspace ? basePool.filter((m) => m.workspace === workspace) : basePool;
    const filteredRecentMedia = sourceMedia.slice(-6).map((m) => {
      if (omitDataUri || (sinceMediaId > 0 && Number(m.id) <= sinceMediaId)) {
        const copy = { ...m };
        delete copy.dataUri;
        return copy;
      }
      return m;
    });
    const workspaceRoots = { ...(localOnly ? {} : getPeerWorkspaceRoots()), ...Object.fromEntries(Object.entries(workspaces || {}).map(([k, v]) => [k, path.basename(String(v || ''))])) };
    let extensionVersion = '7.0.0';
    try {
      const mf = JSON.parse(fsSync.readFileSync(path.join(installation, 'chrome-extension', 'manifest.json'), 'utf8'));
      if (mf?.version) extensionVersion = String(mf.version);
    } catch {}
    const schedView = localOnly ? { dueSchedules: [], nextSchedule: null } : scheduler.getDueRunsForTab({ convId, tabId, tabWs: tabWs || workspace, serverNow: now() });
    const tel = getTelemetrySnap();
    const convState = (typeof getConversationState === 'function' && cleanConv && cleanConv !== 'root')
      ? getConversationState({ conversationId: cleanConv, account: String(account || '').trim(), workspace: cleanTabWs || activeWorkspace })
      : null;
    return {
      ...effectiveNudge,
      ...(convState ? { conversationBinding: convState.binding || null, latestUndoableTurn: convState.latestTurn || null } : {}),
      latestSeq: autopilotNudge.seq,
      extensionVersion,
      streamId,
      serverName,
      activeWorkspace,
      workspaceRoots,
      outbox: autopilotOutbox.slice(-8),
      dueSchedules: schedView.dueSchedules,
      nextSchedule: schedView.nextSchedule,
      browserCleanse: getBrowserCleanseState(),
      recentMedia: filteredRecentMedia,
      activeFollowUp: activeFu ? { id: activeFu.id, status: activeFu.status, summary: activeFu.summary, nextStep: activeFu.nextStep, workspace: activeFu.workspace } : null,
      hasRunningJobs,
      runningJobWorkspaces,
      runningJobConvIds,
      runningJobIds,
      inFlight: tel.inFlight,
      lastToolAdmittedAt: tel.lastToolAdmittedAt,
      lastToolCompletedAt: tel.lastToolCompletedAt,
      lastCompletedTool: tel.lastCompletedTool,
      lastToolWorkspace: tel.lastToolWorkspace,
      lastToolConvId: tel.lastToolConvId,
      serverNow: now()
    };
  }

  return { nudgeAutopilot, ackAutopilotNudge, getAutopilotNudge };
}
