(function() {
  const EXT_VERSION = '7.7.4';
  const bootedWithExtRuntime = Boolean(typeof chrome !== 'undefined' && chrome?.runtime?.id);
  if (window._geminiAutoPilot) {
    const existingCtrl = window._geminiAutoPilotController;
    const isSameRelease = Boolean(
      existingCtrl &&
      existingCtrl.extVersion === EXT_VERSION &&
      existingCtrl.mcpIconWatcherVersion === 79 &&
      existingCtrl.mcpWhiteScreenGuard === 2 &&
      existingCtrl.mcpIsolationGuard === 3 &&
      existingCtrl.mcpAnnotationGuard === 1 &&
      existingCtrl.mcpSchedulerGuard === 1 &&
      existingCtrl.mcpBlankThinkingGuard === 2 &&
      existingCtrl.mcpUnifiedControlGuard === 1
    );
    if (!isSameRelease) {
      existingCtrl?.stop?.(`Upgrading to Auto-Pilot v${EXT_VERSION}`, true);
    } else if (bootedWithExtRuntime) {
      return;
    } else {
      if (confirm(`Gemini Auto-Pilot v${EXT_VERSION} is active. Do you want to STOP it?`)) {
        existingCtrl?.stop?.('Stopped', true);
      }
      return;
    }
  } else if (window._geminiAutoPilotController) {
    if (bootedWithExtRuntime && window._geminiAutoPilotController.extVersion === EXT_VERSION && window._geminiAutoPilotController.mcpBlankThinkingGuard === 2 && window._geminiAutoPilotController.mcpUnifiedControlGuard === 1) {
      return;
    }
    try { window._geminiAutoPilotController.stop(`Restarting Auto-Pilot v${EXT_VERSION}`, true); } catch {}
  }
  if (((location.protocol !== 'https:' || location.hostname !== 'gemini.google.com') && window.__MCP_ALLOW_LOCAL_PREVIEW !== true) || window.top !== window || !document.body) {
    console.warn('[Auto-Pilot v7.0] Run in the top-level Gemini Web tab.');
    return;
  }
  const instanceId = 'ap_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  const isExtensionContextDead = () => bootedWithExtRuntime && (!chrome?.runtime || !chrome.runtime.id);
  try {
    document.dispatchEvent(new CustomEvent('gemini-autopilot-stop-others', { detail: { instanceId } }));
  } catch {}
  window._geminiAutoPilot = true;

  if (window._geminiMcpIconInterval) { clearInterval(window._geminiMcpIconInterval); window._geminiMcpIconInterval = null; }
  if (window._geminiMcpIconObserver) { window._geminiMcpIconObserver.disconnect(); window._geminiMcpIconObserver = null; }
  if (window._geminiAutoPilotInterval) { clearInterval(window._geminiAutoPilotInterval); window._geminiAutoPilotInterval = null; }
  if (window._geminiAutoPilotObserver) { window._geminiAutoPilotObserver.disconnect(); window._geminiAutoPilotObserver = null; }

  const clickedButtons = new WeakSet();
  const processedResponses = new WeakSet();
  const processedTexts = new Set();
  const hydratedMediaNodes = new WeakSet();
  const timers = new Map();
  const config = window._geminiAutoPilotConfig || {};
  const autoApprove = config.autoApprove !== false;
  let startedAt = performance.now();
  let startUrl = location.href;
  function getConversationId(rawHref = location.href) {
    try {
      const u = new URL(rawHref, location.origin);
      const m = u.pathname.match(/^\/(?:u\/\d+\/)?app\/([A-Za-z0-9_-]+)/);
      if (m) return m[1];
      if (/^\/(?:u\/\d+\/)?app\/?$/.test(u.pathname)) return 'root';
    } catch {}
    return '';
  }
  let currentConversationId = getConversationId(location.href);
  let conversationEnteredWallMs = Date.now();
  const conversationOwnedJobIds = new Set();
  const isFixture = /^\/(?:u\/\d+\/)?app\/fixture\b/.test(location.pathname);
  const preferAlwaysAllow = config.alwaysAllow !== undefined ? Boolean(config.alwaysAllow) : !isFixture;
  const MAX_ACTIONS = Number.isInteger(config.maxActions) && config.maxActions > 0 ? config.maxActions : (isFixture ? 20 : 500);
  const MAX_RUNTIME_MS = Number.isFinite(config.maxRuntimeMs) && config.maxRuntimeMs > 0 ? config.maxRuntimeMs : (isFixture ? 30 * 60 * 1000 : 12 * 60 * 60 * 1000);
  const QUIET_MS = 1400;
  const MIN_ACTION_DELAY_MS = Number.isFinite(config.minDelayMs) && config.minDelayMs >= 0 ? Math.floor(config.minDelayMs) : 3000;
  const MAX_ACTION_DELAY_MS = Number.isFinite(config.maxDelayMs) && config.maxDelayMs >= MIN_ACTION_DELAY_MS ? Math.floor(config.maxDelayMs) : 15000;
  const MIN_APPROVAL_DELAY_MS = Number.isFinite(config.minApprovalDelayMs) && config.minApprovalDelayMs >= 0 ? Math.floor(config.minApprovalDelayMs) : (isFixture || config.minDelayMs !== undefined ? MIN_ACTION_DELAY_MS : 180);
  const MAX_APPROVAL_DELAY_MS = Number.isFinite(config.maxApprovalDelayMs) && config.maxApprovalDelayMs >= MIN_APPROVAL_DELAY_MS ? Math.floor(config.maxApprovalDelayMs) : (isFixture || config.maxDelayMs !== undefined ? MAX_ACTION_DELAY_MS : 420);
  const STALL_MS = Number.isFinite(config.stallTimeoutMs) && config.stallTimeoutMs > 0 ? config.stallTimeoutMs : 35000;
  const NUDGE_URL = typeof config.nudgeUrl === 'string' && config.nudgeUrl ? config.nudgeUrl : 'http://127.0.0.1:8788/api/autopilot/nudge';

  const RESPONSE_SELECTOR = 'model-response, [data-message-author-role="model"], [data-test-id="model-response"], [data-test-id*="task-response"], [data-test-id*="spark-response"], task-response, .task-response, message-content, structured-content-container, .markdown-main-panel';
  const USER_SELECTOR = 'user-query, [data-message-author-role="user"]';
  const EDITOR_SELECTOR = '.ql-editor, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""], textarea[aria-label*="prompt" i], textarea[placeholder*="prompt" i], textarea[aria-label*="task" i], textarea[placeholder*="task" i], input[type="text"][aria-label*="prompt" i], input:not([type])[aria-label*="prompt" i], [data-test-id*="task-input"] [contenteditable]';
  const COMPOSER_SELECTOR = 'rich-textarea, input-container, .input-area, .input-area-container, .input-container, .text-input-field, .bottom-container, .chat-input-container, .chat-input, [data-test-id="textarea-wrapper"], form';
  const CHIP_SELECTOR = '.ql-mention, .mention-chip, .extension-chip, .mcp-chip, [data-mention], [data-mention-id], [data-extension-id], [data-type="mention"], [data-denotation-char="@"], at-mention, mat-chip, mat-chip-row, .mdc-evolution-chip';
  const AUXILIARY_SELECTOR = '.ql-mention-list-container, .ql-clipboard, .ql-tooltip, [role="searchbox"], [role="combobox"], [role="listbox"], [role="menu"], at-mentions-menu, at-mentions-menu-v2';

  const CONNECTOR_PATTERN = /^@?((?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?))$/i;
  const CONNECTOR_GLOBAL_PATTERN = /@?((?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?))\b/gi;
  const CONNECTOR_MULTI_PREFIX_PATTERN = /^(?:\s*@?(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?)\b[\s\u00A0]*)+/i;
  const MAGIC_WORD_PATTERN = /say (?:the )?(?:magic )?word[\s:,-]*['"`*_~]*proceed['"`*_~]*/i;
  const REFUSAL_PATTERN = /\bI(?:'m| am) having a hard time fulfilling your request\.?\s*(?:Can I help you with something else instead\??)?|(?:^|\n)\s*(?:Something went wrong|Couldn['’]t complete your request|An error occurred while processing your request|(?:Failed|Unable) to (?:reach|connect to) (?:@?Local\s*MCP(?:\s*\d+)?|remote-workspace-bridge)|(?:@?Local\s*MCP(?:\s*\d+)?|remote-workspace-bridge) (?:didn['’]t|did not) respond)\.?\s*$/i;
  const REFUSAL_RECOVERY_TEXT = 'Call workspace_bootstrap to inspect the latest changes on disk, then continue the next pending item in TASK_PLAN.md in at most 2 tool calls.';
  const BLANK_THINKING_QUIET_MS = Number.isFinite(config.blankThinkingQuietMs) && config.blankThinkingQuietMs >= 0
    ? Math.floor(config.blankThinkingQuietMs)
    : (isFixture ? QUIET_MS : 4000);
  const BLANK_THINKING_MAX_RETRIES = Number.isFinite(config.blankThinkingMaxRetries) && config.blankThinkingMaxRetries >= 0
    ? Math.floor(config.blankThinkingMaxRetries)
    : 2;
  const BLANK_THINKING_RECOVERY_TEXT = 'Your last turn ended at "Finished thinking" with no visible response. Give a concise text response now without repeating heavy media reads.';
  const THOUGHT_CONTAINER_SELECTOR = 'model-thoughts, [data-test-id*="thought"], .thought-container, .thoughts-header, .thoughts-wrapper, .thoughts-content';
  const BLANK_THINKING_LABEL_RE = /\b(?:finished thinking|show thinking|hide thinking|thinking process)\b/i;
  const BLANK_THINKING_CHROME_RE = /^(?:finished thinking|show thinking|hide thinking|thinking process|gemini said|analysis|tools?|thought for \d+\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?))$/i;
  const PROCEED_PATTERNS = [
    MAGIC_WORD_PATTERN,
    /just say ['"`*_~]*proceed['"`*_~]*/i,
    /reply (?:with )?['"`*_~]*proceed['"`*_~]*/i,
    /type ['"`*_~]*proceed['"`*_~]*/i,
    /say ['"`*_~]*proceed['"`*_~]* to continue/i,
    /send ['"`*_~]*proceed['"`*_~]*/i,
    /if you(?:'d| would)? (?:like|want) me to proceed/i,
    /would you like (?:me )?to proceed/i,
    /shall I proceed\??/i,
    /let me know if I should proceed/i,
    /ready to proceed\b/i
  ];

  let pending = null;
  let candidate = null;
  let busy = false;
  let lastApprovalAt = -Infinity;
  let lastProceedAt = -Infinity;
  let lastNudgeCheckAt = -Infinity;
  let lastNudgeId = config.honorInitialNudge ? 0 : null;
  let nudgeInFlight = false;
  let inserting = false;
  let lastRandomDelayMs = -1;
  let consecutiveRefusals = 0;
  let consecutiveBlankThinking = 0;
  const blankThinkingBannerNodes = new WeakSet();
  let lastDetectedConnectors = Array.isArray(config.defaultConnectors) && config.defaultConnectors.length
    ? [...config.defaultConnectors]
    : [config.defaultConnector || 'Local MCP'];
  let lastBridgeState = null;
  let lastStreamId = null;
  let lastHydratedMediaId = config.hydrateInitialMedia ? 0 : null;
  const mediaDataUriCache = new Map();
  let wasRunningJobs = false;
  let lastAutoContinuedResponse = null;
  let approvedCount = 0;
  let proceededCount = 0;
  const delayHistory = [];

  const MCP_PC_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none"><rect width="64" height="64" rx="14" fill="#000000"/><rect x="2" y="2" width="60" height="60" rx="12" stroke="#ffffff" stroke-width="2" stroke-opacity="0.95"/><rect x="8" y="13" width="38" height="27" rx="4" fill="#06121e" stroke="#00e5ff" stroke-width="2.5"/><path d="M15 22L22 26.5L15 31" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><line x1="25" y1="31" x2="34" y2="31" stroke="#00e5ff" stroke-width="3.2" stroke-linecap="round"/><path d="M22 40V46M32 40V46" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round"/><path d="M14 46H40" stroke="#00e5ff" stroke-width="3.2" stroke-linecap="round"/><rect x="11" y="51" width="32" height="4" rx="2" fill="#ffffff"/><rect x="49" y="22" width="9" height="33" rx="2.5" fill="#06121e" stroke="#ffffff" stroke-width="2"/><circle cx="53.5" cy="29" r="2" fill="#00e5ff"/><circle cx="53.5" cy="48" r="2" fill="#00ff88"/><rect x="38" y="4" width="22" height="14" rx="4" fill="#ffffff" stroke="#000000" stroke-width="1.5"/><text x="49" y="14" text-anchor="middle" fill="#000000" font-family="monospace, sans-serif" font-weight="900" font-size="9.5">N1</text></svg>';
  const MCP_PC_ICON_SVG_NODE2 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none"><rect width="64" height="64" rx="14" fill="#000000"/><rect x="2" y="2" width="60" height="60" rx="12" stroke="#ffffff" stroke-width="2" stroke-opacity="0.95"/><rect x="8" y="14" width="48" height="11" rx="3" fill="#180d02" stroke="#ff9500" stroke-width="2.4"/><circle cx="15" cy="19.5" r="2.2" fill="#ffffff"/><circle cx="22" cy="19.5" r="2.2" fill="#ff9500"/><line x1="30" y1="19.5" x2="49" y2="19.5" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/><rect x="8" y="28" width="48" height="11" rx="3" fill="#180d02" stroke="#ff9500" stroke-width="2.4"/><circle cx="15" cy="33.5" r="2.2" fill="#00ff88"/><circle cx="22" cy="33.5" r="2.2" fill="#ff9500"/><line x1="30" y1="33.5" x2="49" y2="33.5" stroke="#ff9500" stroke-width="2.4" stroke-linecap="round"/><rect x="8" y="42" width="48" height="11" rx="3" fill="#180d02" stroke="#ff9500" stroke-width="2.4"/><circle cx="15" cy="47.5" r="2.2" fill="#ffffff"/><circle cx="22" cy="47.5" r="2.2" fill="#00ff88"/><line x1="30" y1="47.5" x2="49" y2="47.5" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/><rect x="38" y="4" width="22" height="14" rx="4" fill="#ff9500" stroke="#000000" stroke-width="1.5"/><text x="49" y="14" text-anchor="middle" fill="#000000" font-family="monospace, sans-serif" font-weight="900" font-size="9.5">N2</text></svg>';
  const MCP_PC_ICON_DATA_URI = 'data:image/svg+xml;utf8,' + encodeURIComponent(MCP_PC_ICON_SVG);
  const MCP_PC_ICON_NODE2_DATA_URI = 'data:image/svg+xml;utf8,' + encodeURIComponent(MCP_PC_ICON_SVG_NODE2);
  const MCP_NOTE10_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none"><rect width="64" height="64" rx="14" fill="#000000"/><rect x="2" y="2" width="60" height="60" rx="12" stroke="#ffffff" stroke-width="2"/><rect x="10" y="10" width="26" height="46" rx="4" fill="#071926" stroke="#00e5ff" stroke-width="2.5"/><circle cx="23" cy="14" r="1.5" fill="#ffffff"/><line x1="18" y1="52" x2="28" y2="52" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><path d="M46 20L52 26L34 44L27 45L28 38L46 20Z" fill="#00ff88" stroke="#000000" stroke-width="1.5"/><rect x="32" y="4" width="28" height="15" rx="4" fill="#ffffff" stroke="#000000" stroke-width="1.5"/><text x="46" y="14.5" text-anchor="middle" fill="#000000" font-family="monospace,sans-serif" font-weight="900" font-size="10">N10</text></svg>';
  const MCP_S22_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none"><rect width="64" height="64" rx="14" fill="#000000"/><rect x="2" y="2" width="60" height="60" rx="12" stroke="#ffffff" stroke-width="2"/><rect x="10" y="10" width="26" height="46" rx="3" fill="#1f0818" stroke="#ff2e93" stroke-width="2.5"/><circle cx="16" cy="18" r="2.2" fill="#ffd200"/><circle cx="16" cy="25" r="2.2" fill="#ffd200"/><circle cx="16" cy="32" r="2.2" fill="#ffd200"/><circle cx="22" cy="18" r="1.6" fill="#00ff88"/><line x1="18" y1="52" x2="28" y2="52" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><rect x="32" y="4" width="28" height="15" rx="4" fill="#ffd200" stroke="#000000" stroke-width="1.5"/><text x="46" y="14.5" text-anchor="middle" fill="#000000" font-family="monospace,sans-serif" font-weight="900" font-size="10">S22</text></svg>';
  const MCP_NOTE10_ICON_DATA_URI = 'data:image/svg+xml;utf8,' + encodeURIComponent(MCP_NOTE10_ICON_SVG);
  const MCP_S22_ICON_DATA_URI = 'data:image/svg+xml;utf8,' + encodeURIComponent(MCP_S22_ICON_SVG);

  const MCP_N1_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABN0lEQVR4nO3XSw7CMAwE0K44AAfgvFyUc7RiAURpQhyn8SeekbygSNB5So3YNqSd3WnCFs8zXPx9yeOwIKwUVzkNVsrPfvqaANrlVQAslc8B8ms1pB5AlwCf65cDWCs/EyA7Sb4AWiUBEAGg9BoAUwFeu8rMCgC4ALf7Q3TCA+TzPR0X7hcAAAAAfIA04QEkEGoA1M0/5RGQRDAJIInQAmgc9blLUALBNIAEAgAoAOn/iZCPgAaARHmzAFLlTe4Aannq/3/XAKQbXw2g++hGBVh2BwAAAMEAzAwApAEYk4bzPue7AAAAAAAAAKIAwj93JID9+RsAAEBvB0iO3g4wMqIAWgHA4D0BYOUdwJkTQCSEYnkABEH4Wz4FWBEh61bPigjk8iUEzxCFHn05fYLTdBdfBWK4eIQceHIP7v+5nOoAAAAASUVORK5CYII=';
  const MCP_N2_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABF0lEQVR4nO3WSw6DMAyEYdR99z1yL9DzpuqiEgTzCDFKxvktzQahlvkUQqaJOZ4kOsMWz6e6+O+SYi5B9FI8fe6JRPk7AXZXQi/lmwD0VD4HyK/t3XMIubUfKAD8r7sD9Fb+CoCx2Zn3zOomOQALo3QFAKAOcLQHnDgHxAYIuQI8Uwxw14O0CgBXAV7Ph1TmhVedagGm9F5k8cfZAGA9nPMAoAYg/wooxB1ANQDUAkQMAAAAwCYIAAchjsLtALwHADUA+VdAIXwGAXACiBgAAACATRAADkIchdsBeA8AagDyr4BC+AwC4AQQMQDkACMhmOUBGARht/wcICJC1m17IiKcLm8hKEMYPcpm9QuiU1w8CkR18RHmC2TDVABKkHwtAAAAAElFTkSuQmCC';
  const MCP_N10_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABIklEQVR4nO3V2w3CMAyF4TwzABMwLIsyRxBIFVXkNA5xEl+OJasqL/T/1EtKmPZkoxM2vJzh8M9PFvcvCA/hjdUZv2KO/2kCaLhdlwPsjF8NQCJoASgxqHMKjINZBdgdXwJcgXCRagAkAgvglectEVwewwFQF6wC4HZ/iG/PO8AMwDEAEAaove25XwH1j8DMAYBmgJWrDuCLcPokAgAAAGhvfv4WANEAzvEAiAYwGA8A0wAC8QAwCyAUDwCTAILxADAHIBwPAFMAE+IBYAZgUjwATAIIxgPADMDEBQAAAAAAAAAAAAAAgCQAdwDgFSDMIzB9dwCwEJwAkPHsu8DBVgEiIFzGnwE8IhRtKRQCO55CsAxBdPRNdjLd4V4ghsNTgHkDEbUlUs6VQo4AAAAASUVORK5CYII=';
  const MCP_S22_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABJ0lEQVR4nO3V3Q3CMAwE4DwzABMwCOMxBjOxUBBIRWlIE6f5950lvzSq1PvkuMaw0mUXLdjgfhUH/zxasU9BaAie6DnD21f73iImAYaM62iA0WPfEyCIMBOA9CwUMAZ6CDA6vPvBsWkIYUjOfKA/BAmAvT+btRQgBaICQDrKRWclAJfrrXqfHfuciegOsFVNgJLwywDk/B1i7zXbAb2vQM0mwMwAPXs6gO/OcH6JBFgFwL9ju7G2j18TgACAABA7AH4JEgAdAH4HEIAA4ADwS5AA6ADwO4AABAAHgF+CBCAAAQhAAAIQgAAEIAABCCAtAmgFgLkCrXsIgARBC0AwvHQKNPQhAAJCNLwLoBHBy2agEMThQwgrQwRy5JVVUtnBtUAUBzcA9QZn+tEnbMvKyAAAAABJRU5ErkJggg==';
  const ALL_MCP_ICON_URIS = new Set([
    MCP_PC_ICON_DATA_URI,
    MCP_PC_ICON_NODE2_DATA_URI,
    MCP_NOTE10_ICON_DATA_URI,
    MCP_S22_ICON_DATA_URI,
    MCP_N1_PNG_URI,
    MCP_N2_PNG_URI,
    MCP_N10_PNG_URI,
    MCP_S22_PNG_URI
  ]);

  const MCP_ICON_STYLE_TEXT = `
    img[data-mcp-icon-node="1"],
    img[data-mcp-icon-node="2"],
    img[data-mcp-icon-node="n10"],
    img[data-mcp-icon-node="s22"] {
      object-fit: contain !important;
      border-radius: 4px !important;
      width: 20px !important;
      height: 20px !important;
      display: inline-block !important;
    }
    [data-mcp-badge="node1"]:not(rich-textarea *):not(.input-area *):not(.ql-editor *):not(div):not(button)::before {
      content: "";
      display: inline-block;
      width: 16px;
      height: 16px;
      margin-right: 5px;
      vertical-align: -3px;
      background: url("${MCP_N1_PNG_URI}") no-repeat center / contain;
    }
    [data-mcp-badge="n10"]:not(rich-textarea *):not(.input-area *):not(.ql-editor *):not(div):not(button)::before {
      content: "";
      display: inline-block;
      width: 16px;
      height: 16px;
      margin-right: 5px;
      vertical-align: -3px;
      background: url("${MCP_N10_PNG_URI}") no-repeat center / contain;
    }
    [data-mcp-badge="s22"]:not(rich-textarea *):not(.input-area *):not(.ql-editor *):not(div):not(button)::before {
      content: "";
      display: inline-block;
      width: 16px;
      height: 16px;
      margin-right: 5px;
      vertical-align: -3px;
      background: url("${MCP_S22_PNG_URI}") no-repeat center / contain;
    }
    [data-mcp-badge="node2"]:not(rich-textarea *):not(.input-area *):not(.ql-editor *):not(div):not(button)::before {
      content: "";
      display: inline-block;
      width: 16px;
      height: 16px;
      margin-right: 5px;
      vertical-align: -3px;
      background: url("${MCP_N2_PNG_URI}") no-repeat center / contain;
    }
    .mcp-inline-media-card {
      margin: 12px 0;
      padding: 12px;
      border-radius: 12px;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #334155;
      width: fit-content;
      max-width: min(100%, 1048px);
      box-sizing: border-box;
      box-shadow: 0 4px 16px rgba(0,0,0,0.25);
    }
    .mcp-inline-media-card img {
      width: auto !important;
      height: auto !important;
      max-width: min(100%, 1024px) !important;
      max-height: 1024px !important;
      object-fit: contain !important;
      image-orientation: from-image;
      border-radius: 8px;
      display: block;
      margin: 0 auto;
      background: #020617;
    }
    .mcp-inline-media-card video {
      width: 100%;
      max-width: min(100%, 1024px) !important;
      max-height: 1024px !important;
      height: auto !important;
      min-height: 180px;
      object-fit: contain !important;
      border-radius: 8px;
      display: block;
      margin: 0 auto;
      background: #020617;
      contain: layout paint;
    }
    model-response single-image,
    model-response .image-container,
    model-response .generated-image-container,
    model-response [class*="image-wrapper"],
    model-response [class*="media-container"] {
      max-height: none !important;
      height: auto !important;
      aspect-ratio: auto !important;
      overflow: visible !important;
    }
    model-response img:not([data-mcp-icon-patched]) {
      max-width: min(100%, 1024px) !important;
      max-height: 1024px !important;
      width: auto !important;
      height: auto !important;
      object-fit: contain !important;
      image-orientation: from-image;
    }
    .mcp-inline-media-caption {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 8px;
      font-size: 12px;
      color: #94a3b8;
      font-family: system-ui, sans-serif;
    }
    .mcp-inline-media-caption {
      gap: 8px;
      flex-wrap: wrap;
    }
    .mcp-inline-media-actions {
      display: inline-flex;
      gap: 6px;
      align-items: center;
    }
    .mcp-inline-media-caption a,
    .mcp-inline-media-caption a:link,
    .mcp-inline-media-caption a:visited,
    .mcp-inline-media-caption a:hover,
    .mcp-inline-media-caption a:active {
      color: #ffffff !important;
      background: #000000 !important;
      border: 1.5px solid #ffffff !important;
      padding: 4px 10px;
      border-radius: 8px;
      text-decoration: none !important;
      font-weight: 700;
      font-size: 12px;
      cursor: pointer;
    }
    .mcp-inline-media-caption a.mcp-download-link,
    .mcp-inline-media-caption a.mcp-download-link:link,
    .mcp-inline-media-caption a.mcp-download-link:visited,
    .mcp-inline-media-caption a.mcp-download-link:hover,
    .mcp-inline-media-caption a.mcp-download-link:active {
      background: #ffffff !important;
      border: 1.5px solid #000000 !important;
      color: #000000 !important;
    }
    .mcp-preview-badge {
      display: inline-flex;
      align-items: center;
      background: #000000 !important;
      color: #ffffff !important;
      border: 1px solid #cbd5e1 !important;
      border-radius: 6px;
      padding: 2px 7px;
      font-size: 11.5px;
      font-weight: 700;
      margin-left: 6px;
    }
    .mcp-preview-badge.is-hd {
      background: #ffffff;
      color: #000000;
      border-color: #ffffff;
    }
    .mcp-image-zoom-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 8px;
      padding: 6px 10px;
      border-radius: 8px;
      background: #09111f;
      border: 1px solid #283750;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .mcp-image-zoom-btns {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .mcp-image-zoom-btn {
      min-height: 34px;
      min-width: 40px;
      padding: 3px 10px;
      border-radius: 7px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      background: #000000 !important;
      color: #ffffff !important;
      border: 1.5px solid #ffffff !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      line-height: 1.1;
    }
    .mcp-image-zoom-btn[aria-pressed="true"],
    .mcp-image-zoom-btn.is-active {
      background: #ffffff !important;
      color: #000000 !important;
      border: 1.5px solid #ffffff !important;
    }
    .mcp-image-zoom-readout {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
      font-weight: 700;
      color: #e2e8f0;
      white-space: nowrap;
    }
    .mcp-studio-card {
      background: #0b1120;
      border: 1px solid #334155;
      border-radius: 14px;
      overflow: hidden;
      margin: 12px 0;
      color: #f8fafc;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
      max-width: 100%;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .mcp-studio-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      background: #0f172a;
      border-bottom: 1px solid #1e293b;
      font-size: 13px;
      font-weight: 700;
      color: #f8fafc;
      flex-wrap: wrap;
    }
    .mcp-studio-meta {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 12px;
      color: #cbd5e1;
      font-weight: 600;
    }
    .mcp-studio-toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 10px 14px;
      background: #0f172a;
      border-top: 1px solid #1e293b;
      align-items: center;
    }
    .mcp-studio-btn {
      min-height: 48px;
      min-width: 48px;
      padding: 0 14px;
      border-radius: 10px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      background: #000000 !important;
      color: #ffffff !important;
      border: 1.5px solid #ffffff !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .mcp-studio-btn[aria-pressed="true"],
    .mcp-studio-btn.is-active {
      background: #ffffff !important;
      color: #000000 !important;
      border: 2px solid #ffffff !important;
    }
    .mcp-studio-subtoolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 12px;
      background: #080f1d;
      border-top: 1px solid #1e293b;
      align-items: center;
    }
    .mcp-studio-subtoolbar:empty {
      display: none;
    }
    .mcp-studio-preset-btn {
      min-height: 36px;
      padding: 4px 10px;
      border-radius: 8px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      background: #000000 !important;
      color: #ffffff !important;
      border: 1.5px solid #cbd5e1 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .mcp-studio-preset-btn.is-active {
      background: #ffffff !important;
      color: #000000 !important;
      border: 1.5px solid #ffffff !important;
    }
    .mcp-3d-pin-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 8px 12px;
      background: #091322;
      border-top: 1px solid #283750;
    }
    .mcp-collapse-toggle-btn {
      min-height: 36px;
      padding: 4px 12px;
      border-radius: 8px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      background: #000000 !important;
      color: #ffffff !important;
      border: 1.5px solid #ffffff !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      line-height: 1.1;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .mcp-collapse-toggle-btn[aria-expanded="false"] {
      background: #ffffff !important;
      color: #000000 !important;
      border: 1.5px solid #ffffff !important;
    }
    .mcp-media-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
      padding-bottom: 8px;
      border-bottom: 1px solid #1e293b;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12.5px;
      font-weight: 700;
      color: #f8fafc;
      cursor: pointer;
      user-select: none;
    }
    .mcp-media-card-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .mcp-inline-media-card.is-collapsed .mcp-media-card-header {
      margin-bottom: 0;
      padding-bottom: 0;
      border-bottom: none;
    }
    .mcp-inline-media-card.is-collapsed > img,
    .mcp-inline-media-card.is-collapsed > video,
    .mcp-inline-media-card.is-collapsed > audio,
    .mcp-inline-media-card.is-collapsed > .mcp-inline-media-caption,
    .mcp-inline-media-card.is-collapsed > .mcp-compare-stage,
    .mcp-inline-media-card.is-collapsed > .mcp-model-stage,
    .mcp-inline-media-card.is-collapsed > .mcp-studio-toolbar,
    .mcp-inline-media-card.is-collapsed > .mcp-studio-subtoolbar,
    .mcp-inline-media-card.is-collapsed > .mcp-3d-pin-banner,
    .mcp-inline-media-card.is-collapsed > .mcp-annot-stage-host,
    .mcp-inline-media-card.is-collapsed > .mcp-image-zoom-bar,
    .mcp-inline-media-card.is-collapsed > .mcp-threejs-stage,
    .mcp-inline-media-card.is-collapsed > .mcp-annot-panel {
      display: none !important;
    }
    .mcp-annot-stage-host {
      position: relative;
      display: block;
      width: 100%;
      max-width: min(100%, 1024px);
      margin: 0 auto;
      overflow: hidden;
      border-radius: 8px;
      background: #020617;
      touch-action: pan-y pinch-zoom;
    }
    .mcp-annot-stage-host.is-zoomed {
      display: flex;
      align-items: center;
      justify-content: center;
      touch-action: none;
      cursor: grab;
    }
    .mcp-annot-stage-host.is-dragging {
      cursor: grabbing;
    }
    .mcp-annot-stage-host > img {
      transform-origin: center center;
      user-select: none;
      -webkit-user-drag: none;
      flex-shrink: 0;
    }
    .mcp-threejs-stage {
      position: relative;
      width: min(860px, 100%);
      height: 440px;
      background: #070b12;
      overflow: hidden;
    }
    .mcp-threejs-stage iframe {
      width: 100%;
      height: 100%;
      border: 0;
      display: block;
      background: #070b12;
    }
    .mcp-annot-overlay {
      position: absolute;
      inset: 0;
      z-index: 22;
      pointer-events: none;
      touch-action: none;
      user-select: none;
    }
    .mcp-annot-overlay.is-selecting {
      pointer-events: auto;
      cursor: crosshair;
      outline: none;
    }
    .mcp-annot-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      overflow: visible;
    }
    .mcp-annot-dot {
      position: absolute;
      width: 6px;
      height: 6px;
      background: #ffffff;
      border: 1px solid #000000;
      border-radius: 50%;
      transform: translate(-50%, -50%);
      pointer-events: none;
      box-sizing: border-box;
    }
    .mcp-annot-dot.is-start {
      width: 9px;
      height: 9px;
    }
    .mcp-annot-box-tag {
      position: absolute;
      background: #ffffff;
      color: #000000;
      border: 1px solid #000000;
      border-radius: 4px;
      padding: 0 5px;
      font-size: 11px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      line-height: 1.35;
      white-space: nowrap;
      transform: translate(0, -100%);
      pointer-events: none;
    }
    .mcp-annot-toggle-btn {
      min-height: 34px;
      padding: 4px 11px;
      border-radius: 7px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      background: #ffffff !important;
      color: #000000 !important;
      border: 1px solid #000000 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      line-height: 1.1;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .mcp-annot-toggle-btn[aria-pressed="true"] {
      background: #e0ecff !important;
      color: #000000 !important;
      border: 1px solid #000000 !important;
    }
    .mcp-annot-panel {
      display: none;
      flex-direction: column;
      gap: 8px;
      margin-top: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      background: #ffffff !important;
      border: 1px solid #000000 !important;
      color: #000000 !important;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .mcp-annot-panel.is-open {
      display: flex;
    }
    .mcp-annot-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .mcp-annot-chip {
      background: #ffffff !important;
      color: #000000 !important;
      border: 1px solid #000000 !important;
      border-radius: 5px;
      padding: 3px 8px;
      font-size: 12px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      white-space: nowrap;
    }
    .mcp-annot-input {
      flex: 1;
      min-width: 180px;
      min-height: 36px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid #000000 !important;
      background: #ffffff !important;
      color: #000000 !important;
      font-size: 13px;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .mcp-annot-input::placeholder {
      color: #52525b !important;
    }
    .mcp-annot-cta-btn {
      min-height: 38px;
      padding: 6px 13px;
      border-radius: 6px;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
      background: #ffffff !important;
      color: #000000 !important;
      border: 1px solid #000000 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .mcp-annot-sec-btn {
      min-height: 36px;
      padding: 5px 11px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      background: #ffffff !important;
      color: #000000 !important;
      border: 1px solid #000000 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
    }
    .mcp-inline-media-card.is-collapsed.mcp-studio-card > .mcp-studio-header {
      border-bottom: none;
    }
    .mcp-studio-header {
      cursor: pointer;
      user-select: none;
    }
    .mcp-studio-header-right {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .mcp-media-turn-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      margin: 10px 0 6px;
      padding: 8px 12px;
      border-radius: 10px;
      background: #0f172a;
      border: 1px solid #334155;
      color: #f8fafc;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 12.5px;
      font-weight: 700;
      max-width: min(100%, 1048px);
      box-sizing: border-box;
    }
    .mcp-media-turn-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .mcp-compare-stage {
      position: relative;
      width: 100%;
      min-height: 180px;
      background: #020617;
      user-select: none;
      -webkit-user-select: none;
      touch-action: none;
      overflow: hidden;
      display: block;
      cursor: ew-resize;
      contain: layout paint;
      outline: none;
    }
    .mcp-compare-stage:focus-visible {
      box-shadow: inset 0 0 0 2px #38bdf8;
    }
    .mcp-compare-stage.is-zoomed {
      cursor: grab;
    }
    .mcp-compare-stage.is-zoomed.is-panning {
      cursor: grabbing;
    }
    .mcp-compare-stage img.mcp-compare-after {
      display: block;
      width: 100%;
      height: auto;
      max-height: 540px;
      object-fit: contain;
      transform-origin: center center;
      background: #020617;
      pointer-events: none;
      -webkit-user-drag: none;
    }
    .mcp-compare-before-clip {
      position: absolute;
      inset: 0;
      overflow: hidden;
      clip-path: inset(0 var(--mcp-clip-right, 50%) 0 0);
      will-change: clip-path;
      pointer-events: none;
    }
    .mcp-compare-stage img.mcp-compare-before {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
      transform-origin: center center;
      pointer-events: none;
      -webkit-user-drag: none;
      background: #020617;
    }
    .mcp-compare-handle {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      width: 0;
      transform: translate3d(var(--mcp-split-px, 0px), 0, 0);
      will-change: transform;
      pointer-events: none;
      z-index: 5;
    }
    .mcp-compare-stage:not([data-px-ready="1"]) .mcp-compare-handle {
      left: var(--mcp-split, 50%);
      transform: none;
    }
    .mcp-compare-divider {
      position: absolute;
      top: 0;
      bottom: 0;
      left: -1px;
      width: 2px;
      background: #ffffff;
      box-shadow: 0 0 6px rgba(0, 0, 0, 0.85);
    }
    .mcp-compare-knob {
      position: absolute;
      top: 50%;
      left: 0;
      width: 34px;
      height: 34px;
      border-radius: 999px;
      background: #ffffff;
      color: #000000;
      border: 2px solid #000000;
      font-weight: 900;
      font-size: 13px;
      display: flex;
      align-items: center;
      justify-content: center;
      transform: translate(-50%, -50%);
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.55);
      transition: transform 0.1s ease-out;
    }
    .mcp-compare-stage.is-dragging .mcp-compare-knob {
      transform: translate(-50%, -50%) scale(1.08);
    }
    .mcp-compare-pill {
      position: absolute;
      top: 10px;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.82);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.75);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.03em;
      z-index: 6;
      pointer-events: none;
      transition: opacity 0.12s ease-out;
    }
    .mcp-compare-stage.is-dragging .mcp-compare-pill {
      opacity: 0.25;
    }
    .mcp-compare-pill.is-before { left: 10px; }
    .mcp-compare-pill.is-after { right: 10px; }
    .mcp-compare-stage[data-mode="side"] {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      padding: 6px;
      cursor: default;
    }
    .mcp-compare-stage[data-mode="side"] .mcp-compare-before-clip {
      display: contents;
    }
    .mcp-compare-stage[data-mode="side"] img.mcp-compare-before {
      position: static;
      clip-path: none;
      will-change: auto;
      height: auto;
      max-height: 520px;
    }
    .mcp-compare-stage[data-mode="side"] .mcp-compare-handle {
      display: none;
    }
    .mcp-compare-diff-canvas {
      display: none;
      width: 100%;
      height: auto;
      max-height: 540px;
      object-fit: contain;
      transform-origin: center center;
      background: #020617;
    }
    .mcp-compare-stage[data-mode="diff"] {
      cursor: crosshair;
    }
    .mcp-compare-stage[data-mode="diff"] .mcp-compare-before-clip,
    .mcp-compare-stage[data-mode="diff"] img.mcp-compare-before,
    .mcp-compare-stage[data-mode="diff"] img.mcp-compare-after,
    .mcp-compare-stage[data-mode="diff"] .mcp-compare-handle {
      display: none;
    }
    .mcp-compare-stage[data-mode="diff"] .mcp-compare-diff-canvas {
      display: block;
    }
    .mcp-compare-loupe {
      position: absolute;
      left: 0;
      top: 0;
      width: 160px;
      height: 160px;
      border-radius: 10px;
      border: 2px solid #ffffff;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.75);
      pointer-events: none;
      z-index: 8;
      display: none;
      background: #000000;
      image-rendering: pixelated;
      will-change: transform;
    }
    .mcp-model-stage {
      position: relative;
      width: 100%;
      background: radial-gradient(circle at 50% 34%, #1e293b 0%, #020617 80%);
      overflow: hidden;
      touch-action: none;
      user-select: none;
    }
    canvas.mcp-model-canvas {
      display: block;
      width: 100%;
      height: 420px;
      cursor: grab;
    }
    canvas.mcp-model-canvas:active {
      cursor: grabbing;
    }
    .mcp-model-hud {
      position: absolute;
      left: 12px;
      bottom: 12px;
      padding: 5px 11px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.84);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.4);
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 12px;
      pointer-events: none;
    }
  `;

  function getPageCspNonce() {
    const el = document.querySelector('style[nonce], script[nonce], [nonce]');
    return el ? (el.nonce || el.getAttribute('nonce') || '') : '';
  }
  function injectStyleOnce() {
    try {
      let styleEl = document.getElementById('gemini-autopilot-mcp-icon-style');
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'gemini-autopilot-mcp-icon-style';
        const nonce = getPageCspNonce();
        if (nonce) { styleEl.nonce = nonce; styleEl.setAttribute('nonce', nonce); }
        (document.head || document.documentElement).appendChild(styleEl);
      }
      if (styleEl.textContent !== MCP_ICON_STYLE_TEXT) styleEl.textContent = MCP_ICON_STYLE_TEXT;
    } catch {}
  }
  injectStyleOnce();

  function patchAlwaysVisibleAndFocused() {
    try {
      delete document.visibilityState;
      delete document.hidden;
      delete document.hasFocus;
    } catch {}
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try { chrome.runtime.sendMessage({ type: 'MCP_ENSURE_ALWAYS_VISIBLE' }, () => void chrome.runtime.lastError); } catch {}
    }
  }
  patchAlwaysVisibleAndFocused();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestAnimationFrame(() => {
        try {
          if (document.documentElement?.style.transform === 'translateZ(0)') document.documentElement.style.transform = '';
          if (document.body?.style.transform === 'translateZ(0)') document.body.style.transform = '';
          patchMcpConnectorIcons(false);
          hydrateAllResponses();
        } catch {}
      });
    }
  }, { passive: true });

  function triggerClick(el) {
    if (!el) return;
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
    try { el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 })); } catch {}
    try { el.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 })); } catch {}
    try { el.click(); } catch {}
  }

  const bgTimerCallbacks = new Map();
  let bgTimerSeq = 0;
  let bgPort = null;

  function connectBackgroundKeepalive() {
    if (isFixture || typeof chrome === 'undefined' || !chrome?.runtime?.connect) return;
    try {
      bgPort = chrome.runtime.connect({ name: 'mcp-autopilot-keepalive' });
      bgPort.onMessage.addListener((msg) => {
        if (msg?.type === 'MCP_AUTOPILOT_TICK') {
          if (msg.scheduleWake) {
            lastNudgeCheckAt = 0;
            if (!busy && !pending) void pollRemoteNudge(false);
          }
          if (active() && !busy && !pending) void loop();
        } else if (msg?.type === 'MCP_BG_DELAY_DONE' && msg.id) {
          const cb = bgTimerCallbacks.get(msg.id);
          if (cb) { bgTimerCallbacks.delete(msg.id); cb(); }
        }
      });
      bgPort.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        bgPort = null;
        if (active()) setTimeout(connectBackgroundKeepalive, 1500);
      });
    } catch {}
  }
  connectBackgroundKeepalive();

  const MCP_TOOL_CARD_RE = /Local\s*MCP|Note\s*MCP|S22\s*MCP|remote-workspace-bridge|\b(?:workspace_bootstrap|batch_action|dsh_exec|read_file|read_files|write_file|activity_stream|memory_record|subagent_exec|native_job_status|native_job_cancel|select_workspace|task_follow_up|task_checkpoint|task_scheduler|harness_skills|verify_artifact|note_batch_action|note_device_status|note_storage_manager|note_system_doctor|note_file_transfer|note_ui_automate|note_product_test|s22_batch_action|s22_device_status|s22_storage_manager|s22_system_doctor|s22_file_transfer|s22_ui_automate|s22_product_test)\b/i;

  let cachedDocRoots = null;
  let cachedDocRootsAt = 0;
  let domMutationEpoch = 1;
  function invalidateCachedDocRoots() {
    cachedDocRoots = null;
    cachedDocRootsAt = 0;
    domMutationEpoch++;
  }
  function collectAllRoots(startRoot = document) {
    const isDoc = startRoot === document;
    const nowMs = performance.now();
    if (isDoc && cachedDocRoots && (nowMs - cachedDocRootsAt) < 2500) {
      return cachedDocRoots.filter(r => r === document || r.host?.isConnected);
    }
    const roots = [startRoot];
    const walk = (node) => {
      if (!node || !node.querySelectorAll) return;
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
      }
    };
    try { walk(startRoot); } catch {}
    if (isDoc) {
      cachedDocRoots = roots;
      cachedDocRootsAt = nowMs;
    }
    return roots;
  }

  function cleanStaleChatBoxIcons() {
    for (const el of document.querySelectorAll('[data-mcp-badge], [data-mcp-mention-badge], [data-mcp-icon-node], [data-mcp-icon-patched]')) {
      if (el.tagName === 'DIV' || el.tagName === 'BUTTON' || el.closest('rich-textarea, .input-area, .input-area-container, .ql-editor')) {
        el.removeAttribute('data-mcp-badge');
        el.removeAttribute('data-mcp-mention-badge');
        el.removeAttribute('data-mcp-icon-node');
        el.removeAttribute('data-mcp-icon-patched');
      }
    }
  }

  function collectResponseContainers(startRoot = document) {
    const raw = [];
    const seen = new Set();
    const roots = collectAllRoots(startRoot);
    for (const r of roots) {
      if (!r?.querySelectorAll) continue;
      for (const el of r.querySelectorAll(RESPONSE_SELECTOR)) {
        if (seen.has(el)) continue;
        if (el.closest?.(USER_SELECTOR + ', ' + COMPOSER_SELECTOR + ', model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card')) continue;
        seen.add(el);
        raw.push(el);
      }
    }
    const topLevel = raw.filter(el => !raw.some(other => other !== el && other.contains?.(el)));
    if (topLevel.length === 0) {
      for (const r of roots) {
        const scopeBody = r === document ? document.body : r;
        if (!scopeBody) continue;
        try {
          const walker = document.createTreeWalker(scopeBody, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              const v = node.nodeValue || '';
              if (!v.includes('LOCAL_MEDIA:') && !v.includes('/media/') && !v.includes('/api/media')) return NodeFilter.FILTER_SKIP;
              const p = node.parentElement;
              if (!p) return NodeFilter.FILTER_REJECT;
              if (p.closest(USER_SELECTOR + ', ' + COMPOSER_SELECTOR + ', pre, code, script, style, model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token')) {
                return NodeFilter.FILTER_REJECT;
              }
              if (topLevel.some(c => c.contains?.(p))) return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_ACCEPT;
            }
          });
          let tn;
          while ((tn = walker.nextNode()) !== null) {
            const p = tn.parentElement;
            const fallbackHost = p?.closest('message-content, structured-content-container, .markdown-main-panel, .markdown, article, section, [role="listitem"], main > div') || p?.parentElement || p;
            if (fallbackHost && !seen.has(fallbackHost) && !topLevel.some(c => c.contains?.(fallbackHost))) {
              seen.add(fallbackHost);
              for (let i = topLevel.length - 1; i >= 0; i--) {
                if (fallbackHost.contains?.(topLevel[i])) topLevel.splice(i, 1);
              }
              topLevel.push(fallbackHost);
            }
          }
        } catch {}
      }
    }
    return topLevel;
  }

  const MCP_DISCONNECTED_TURN_RE = /(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?)\s+(?:isn['’]t|is\s+not|aren['’]t|are\s+not)\s+connected\b|reply\s+with\s+@?(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP)\s+tagged\s+in\s+your\s+message/i;
  const MCP_TOOL_EXEC_RE = /\b(?:workspace_bootstrap|batch_action|dsh_exec|dsh_ptc|read_file|read_files|write_file|activity_stream|memory_record|subagent_exec|native_job_status|native_job_cancel|select_workspace|list_workspaces|task_follow_up|task_checkpoint|task_plan|harness_skills|verify_artifact|computer_mcp_\w+|note_batch_action|note_device_status|note_storage_manager|note_system_doctor|note_file_transfer|note_ui_automate|note_product_test|s22_batch_action|s22_device_status|s22_storage_manager|s22_system_doctor|s22_file_transfer|s22_ui_automate|s22_product_test)\b/i;

  function responseIndicatesDisconnectedMcp(respEl) {
    if (!respEl) return false;
    const clean = (typeof extractResponseTextWithoutCode === 'function' ? extractResponseTextWithoutCode(respEl) : '') || respEl.textContent || '';
    return MCP_DISCONNECTED_TURN_RE.test(clean);
  }

  function isToolbarOrOverlayChrome(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest('.cdk-overlay-container, ' + COMPOSER_SELECTOR + ', ' + USER_SELECTOR + ', bard-sidenav, bard-sidenav-container > side-navigation-v2, nav, header, [role="navigation"], [role="banner"]'));
  }

  function isEstablishedConversationTab() {
    if (isFixture) return true;
    if (!currentConversationId || currentConversationId === 'root') return false;
    if (document.querySelectorAll(USER_SELECTOR).length === 0) return false;
    if (collectResponseContainers(document).length === 0) return false;
    return true;
  }

  function conversationHasMcpToolExecution() {
    if (isFixture) return true;
    if (!isEstablishedConversationTab()) return false;
    for (const root of collectAllRoots(document)) {
      for (const card of root.querySelectorAll?.('.tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(card)) continue;
        const t = card.textContent || '';
        if (MCP_TOOL_CARD_RE.test(t) && !MCP_DISCONNECTED_TURN_RE.test(t)) return true;
      }
    }
    for (const resp of collectResponseContainers(document)) {
      for (const drawer of resp.querySelectorAll?.('extension-processing, mat-expansion-panel, .tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(drawer)) continue;
        const t = drawer.textContent || '';
        if (MCP_TOOL_CARD_RE.test(t) && !MCP_DISCONNECTED_TURN_RE.test(t)) return true;
      }
      const txt = resp.textContent || '';
      if (MCP_TOOL_EXEC_RE.test(txt) || txt.includes('LOCAL_MEDIA:') || txt.includes('/api/media?path=')) return true;
    }
    return false;
  }

  function conversationMentionsJobId(jobId) {
    const full = String(jobId || '').trim();
    if (!full) return false;
    if (!isFixture && (!currentConversationId || currentConversationId === 'root')) return false;
    if (conversationOwnedJobIds.has(full)) return true;
    const short8 = full.slice(0, 8);
    const validShort = /^[a-f0-9]{8}$/i.test(short8) ? short8.toLowerCase() : '';
    const shortRe = validShort ? new RegExp(`\\b${validShort}\\b`, 'i') : null;
    const fullLow = full.toLowerCase();
    for (const root of collectAllRoots(document)) {
      for (const drawer of root.querySelectorAll?.('.tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(drawer)) continue;
        const txt = (drawer.textContent || '').toLowerCase();
        if (txt && (txt.includes(fullLow) || (shortRe && shortRe.test(txt)))) {
          conversationOwnedJobIds.add(full);
          return true;
        }
      }
    }
    for (const resp of collectResponseContainers(document)) {
      for (const drawer of resp.querySelectorAll?.('extension-processing, mat-expansion-panel, .tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(drawer)) continue;
        const txt = (drawer.textContent || '').toLowerCase();
        if (txt && (txt.includes(fullLow) || (shortRe && shortRe.test(txt)))) {
          conversationOwnedJobIds.add(full);
          return true;
        }
      }
      const txt = (resp?.textContent || '').toLowerCase();
      if (txt && (txt.includes(fullLow) || (shortRe && shortRe.test(txt)))) {
        conversationOwnedJobIds.add(full);
        return true;
      }
    }
    return false;
  }

  function revealCollapsedToolDrawersForJobCheck(data) {
    if (isFixture || generating() || !data?.jobReceipt?.jobId) return false;
    if (!isEstablishedConversationTab() || !nudgeConnectorMatchesConversation(data) || !conversationHasMcpToolExecution()) return false;
    const responses = collectResponseContainers(document);
    const recentResps = responses.slice(-2);
    let clickedAny = false;
    for (const resp of recentResps) {
      for (const hdr of queryAllDeep('mat-expansion-panel-header[aria-expanded="false"], [data-test-id*="tool"][aria-expanded="false"], .tool-call-card [aria-expanded="false"], extension-processing [aria-expanded="false"]', resp)) {
        if (hdr.hasAttribute('data-mcp-jobprobe-expanded') || isMenuOrToolbarTrigger(hdr) || !visible(hdr)) continue;
        hdr.setAttribute('data-mcp-jobprobe-expanded', 'true');
        triggerClick(hdr);
        clickedAny = true;
      }
    }
    return clickedAny;
  }

  function chatUsesMcp() {
    if (isFixture) return true;
    if (!currentConversationId || currentConversationId === 'root') return false;
    const turns = document.querySelectorAll(USER_SELECTOR);
    if (!turns.length) return false;
    for (const turn of turns) {
      if (extractMentionsFromTurn(turn).length > 0) return true;
      if (/@(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?)\b/i.test(turn.textContent || '')) return true;
    }
    return conversationHasMcpToolExecution();
  }

  let lastIconPatchAt = 0;
  function patchMcpConnectorIcons(force = false) {
    if (!isFixture && !force && document.visibilityState === 'hidden') return;
    const nowPatchMs = performance.now();
    if (!isFixture && !force && (nowPatchMs - lastIconPatchAt) < 1200 && !document.querySelector('at-mentions-menu, at-mentions-menu-v2, [role="listbox"], .ql-mention-list-container')) {
      return;
    }
    lastIconPatchAt = nowPatchMs;
    injectStyleOnce();
    cleanStaleChatBoxIcons();
    const allRoots = collectAllRoots(document);
    for (const root of allRoots) {
      for (const img of root.querySelectorAll('img')) {
        if (img.closest && (img.closest('.mcp-inline-media-card, .mcp-inline-media-gallery, rich-textarea, .input-area, .ql-editor') || img.hasAttribute('data-media-raw-src'))) continue;
        const rawSrc = img.getAttribute('src') || '';
        if (rawSrc.includes('/media/')) continue;
        const row = img.closest && img.closest('[role="option"], [role="menuitem"], mat-option, li, .tool-call-card, extension-processing, mat-expansion-panel-header');
        const rowText = ((img.getAttribute('alt') || '') + ' ' + (row?.textContent || '').slice(0, 180)).replace(/\s+/g, ' ').trim();
        const isTsNetIcon = rawSrc.includes('.ts.net') || (rawSrc.includes('favicons') && /ts\.net/i.test(rawSrc));
        const isMcpRow = Boolean(row && /(?:Local\s*MCP|Note\s*MCP|S22\s*MCP|remote-workspace-bridge|note_batch_action|s22_batch_action|s22_product_test|note_device_status|s22_device_status)/i.test(rowText));
        if (isTsNetIcon || isMcpRow) {
          let nodeType = '1';
          let targetPng = MCP_N1_PNG_URI;
          if (/s22[-_\s]*mcp|s22_|:10000/i.test(rawSrc + ' ' + rowText)) {
            nodeType = 's22';
            targetPng = MCP_S22_PNG_URI;
          } else if (/note[-_\s]*mcp|note_|:8443/i.test(rawSrc + ' ' + rowText)) {
            nodeType = 'n10';
            targetPng = MCP_N10_PNG_URI;
          } else if (/node=2|node-peer-2|(?:Local\s*MCP|remote-workspace-bridge)\s*2\b/i.test(rawSrc + ' ' + rowText)) {
            nodeType = '2';
            targetPng = MCP_N2_PNG_URI;
          }
          img.setAttribute('data-mcp-icon-patched', 'true');
          img.setAttribute('data-mcp-icon-node', nodeType);
          if (img.src !== targetPng) {
            img.src = targetPng;
          }
          if (img.hasAttribute('srcset')) img.removeAttribute('srcset');
        }
      }
      for (const node of root.querySelectorAll('user-query strong, user-query b, mat-option span')) {
        if (node.children && node.children.length > 0) continue;
        const clean = (node.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
        if (CONNECTOR_PATTERN.test(clean)) {
          let badgeType = 'node1';
          if (/s22/i.test(clean)) badgeType = 's22';
          else if (/note/i.test(clean)) badgeType = 'n10';
          else if (/2\b/.test(clean)) badgeType = 'node2';
          node.setAttribute('data-mcp-mention-badge', 'true');
          node.setAttribute('data-mcp-badge', badgeType);
        }
      }
    }
  }
  patchMcpConnectorIcons();

  const MEDIA_URL_REGEX = /(?:https?:\/\/[^\s"'<>)\]\x60]+)?\/media\/[^\s"'<>)\]\x60]+?\.(?:png|jpe?g|webp|gif|svg|bmp|ico|mp4|webm|mov|ogv|mp3|wav|ogg|pdf|docx?|xlsx?|pptx?|ai|eps|ps|zip|7z|tar|gz|csv|txt|md|json|glb|gltf|stl|obj|html?|vectorcraft)(?:\?[^\s"'<>)\]\x60]*)?/gi;
  const LOCAL_COMPARE_TOKEN_REGEX = /\[LOCAL_MEDIA:\s*(?:compare|ab|diff)\s*\|\s*["'\x60]?([^|\]"'\x60]+?)["'\x60]?\s*\|\s*["'\x60]?([^|\]"'\x60]+?)["'\x60]?(?:\|([^\]\s"'<>\x60]*))?\]/gi;
  const LOCAL_MODEL_TOKEN_REGEX = /\[LOCAL_MEDIA:\s*(?:(?:model|3d|glb|obj)\s*\|\s*)?["'\x60]?([^|\]"'\x60]+?\.(?:glb|obj)(?:\?[^|\]"'\x60]*)?)["'\x60]?(?:\|([^\]\s"'<>\x60]*))?\]/gi;
  const LOCAL_THREEJS_TOKEN_REGEX = /\[LOCAL_MEDIA:\s*(?:threejs|three|webgl)\s*\|\s*["'\x60]?([^|\]"'\x60]+?)["'\x60]?(?:\|([^\]\s"'<>\x60]*))?\]/gi;
  const LOCAL_MEDIA_TOKEN_REGEX = /\[LOCAL_MEDIA:\s*(?:(?:image|img|photo|figure|hq|hd|full|raw|video|audio|binary|png|jpe?g|webp|gif|svg|bmp|mp4|webm)\s*\|\s*)?["'\x60]?([^|\]"'\x60]+?)["'\x60]?(?:\|([^\]\s"'<>\x60]*))?\]/gi;
  const mediaByPathCache = new Map();

  function normalizeWorkspaceRelPath(rawRel) {
    let clean = String(rawRel || '').trim().replace(/^["'\x60]+|["'\x60]+$/g, '').replaceAll('\\', '/');
    clean = clean.replace(/^(?:sandbox|file):\/+/i, '').replace(/^\.\//, '');
    let inferredWs = '';
    if (/^[A-Za-z]:\//.test(clean) || clean.startsWith('/workspace/')) {
      clean = clean.replace(/^\/workspace\//, '');
      for (const [wsKey, folderBase] of Object.entries(bridgeWorkspaceRoots || {})) {
        if (!folderBase) continue;
        const normBase = String(folderBase).replaceAll('\\', '/').replace(/\/+$/, '');
        const idx = clean.toLowerCase().lastIndexOf('/' + normBase.toLowerCase() + '/');
        if (idx >= 0) {
          clean = clean.slice(idx + normBase.length + 2);
          if (!inferredWs || wsKey !== 'custom') inferredWs = wsKey;
          break;
        }
      }
    }
    return { relPath: clean.replace(/^\/+/, ''), inferredWs };
  }
  const mediaBlobUrlCache = new Map();
  const mediaMetaCache = new Map();
  let bridgeActiveWorkspace = '';
  let bridgeWorkspaceRoots = {};

  function extractWsFromUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    try {
      const qIdx = rawUrl.indexOf('?');
      if (qIdx >= 0) {
        const sp = new URLSearchParams(rawUrl.slice(qIdx + 1));
        return (sp.get('ws') || '').replace(/[\])}>"'\x60\s]+$/g, '').trim();
      }
      const u = new URL(normalizeMediaUrl(rawUrl), location.origin);
      return (u.searchParams.get('ws') || '').replace(/[\])}>"'\x60\s]+$/g, '').trim();
    } catch {
      return '';
    }
  }

  function stripKeyWs(mKey) {
    if (typeof mKey !== 'string' || !mKey) return '';
    const qIdx = mKey.indexOf('?');
    return qIdx >= 0 ? mKey.slice(0, qIdx) : mKey;
  }

  function inferTurnWorkspace(responseEl, opts = {}) {
    const fallbackRecent = opts.fallbackRecent !== false;
    const checkScope = (el) => {
      if (!el) return '';
      for (const a of el.querySelectorAll?.('a[href*="ws="], img[src*="ws="], img[data-media-raw-src*="ws="], video[src*="ws="], video[data-media-raw-src*="ws="], .mcp-inline-media-card[data-media-key*="?ws="]') || []) {
        const raw = a.getAttribute('data-media-key') || a.getAttribute('data-media-raw-src') || a.getAttribute('href') || a.getAttribute('src') || '';
        const ws = extractWsFromUrl(raw);
        if (ws) return ws;
      }
      const txt = (el.textContent || '').slice(0, 24000);
      const wsUrlMatch = txt.match(/[?&]ws=([A-Za-z0-9_.-]{1,64})/);
      if (wsUrlMatch) return decodeURIComponent(wsUrlMatch[1]);
      const wsJsonMatch = txt.match(/["']?workspace["']?\s*:\s*["']([A-Za-z0-9_.-]{1,64})["']/);
      if (wsJsonMatch) return wsJsonMatch[1];
      const wsEntries = Object.entries(bridgeWorkspaceRoots || {});
      if (wsEntries.length) {
        for (const [wsKey, folderBase] of wsEntries) {
          if (wsKey === 'mcp' || wsKey === 'custom') continue;
          const escKey = wsKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`\\b${escKey}\\b`, 'i').test(txt)) return wsKey;
          if (folderBase && folderBase.length >= 3) {
            const escBase = String(folderBase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`(?:\\\\|/)${escBase}(?:\\\\|/|\\b)`, 'i').test(txt)) return wsKey;
            if (String(folderBase).length >= 4 && !/^(?:main|root|work|code|proj|temp|test|apps|data)$/i.test(String(folderBase))) {
              if (new RegExp(`\\b${escBase}\\b`, 'i').test(txt)) return wsKey;
            }
          }
        }
      }
      return '';
    };
    const direct = checkScope(responseEl);
    if (direct) return direct;
    if (responseEl?.previousElementSibling) {
      const prev = checkScope(responseEl.previousElementSibling);
      if (prev) return prev;
    }
    if (!fallbackRecent) return '';
    const turns = [...document.querySelectorAll(`${USER_SELECTOR}, ${RESPONSE_SELECTOR}`)];
    for (let i = turns.length - 1; i >= Math.max(0, turns.length - 6); i--) {
      const w = checkScope(turns[i]);
      if (w) return w;
    }
    return '';
  }
  let cachedConvWsSig = '';
  let cachedConvWsVal = '';
  function inferConversationWorkspace() {
    const turns = document.querySelectorAll(`${USER_SELECTOR}, ${RESPONSE_SELECTOR}`);
    const lastTurn = turns.length ? turns[turns.length - 1] : null;
    const wsRootCount = Object.keys(bridgeWorkspaceRoots || {}).length;
    const sig = `${currentConversationId}:${turns.length}:${lastTurn?.textContent?.length || 0}:${wsRootCount}`;
    if (sig === cachedConvWsSig) return cachedConvWsVal;
    let resolved = '';
    for (let i = turns.length - 1; i >= 0; i--) {
      const w = inferTurnWorkspace(turns[i], { fallbackRecent: false });
      if (w) { resolved = w; break; }
    }
    cachedConvWsSig = sig;
    cachedConvWsVal = resolved;
    return resolved;
  }
  function formatMediaBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  const responseExtraMediaMap = new WeakMap();
  const autoAttachedMediaIds = new Set();
  const collapsedMediaState = new Map();

  function readSavedMediaCollapsed(prefKey) {
    if (!prefKey) return false;
    if (collapsedMediaState.has(prefKey)) return Boolean(collapsedMediaState.get(prefKey));
    try {
      const v = sessionStorage.getItem('mcp_media_collapsed::' + prefKey);
      if (v === '1') {
        collapsedMediaState.set(prefKey, true);
        return true;
      }
      if (v === '0') {
        collapsedMediaState.set(prefKey, false);
        return false;
      }
    } catch {}
    return false;
  }

  function writeSavedMediaCollapsed(prefKey, collapsed) {
    if (!prefKey) return;
    const flag = Boolean(collapsed);
    collapsedMediaState.set(prefKey, flag);
    try {
      sessionStorage.setItem('mcp_media_collapsed::' + prefKey, flag ? '1' : '0');
    } catch {}
  }

  function refreshTurnMediaControlSummary(responseEl) {
    if (!responseEl) return;
    const bar = responseEl.querySelector('.mcp-media-turn-controls');
    if (!bar) return;
    const cards = [...responseEl.querySelectorAll('.mcp-inline-media-card')];
    const total = cards.length;
    const openCount = cards.filter((c) => !c.classList.contains('is-collapsed')).length;
    const labelEl = bar.querySelector('.mcp-media-turn-label');
    if (labelEl) {
      labelEl.textContent = `🖼️ Display Media (${openCount}/${total} open)`;
    }
  }

  function setMediaCardCollapsed(card, collapsed, persist = true) {
    if (!card) return;
    const next = Boolean(collapsed);
    card.classList.toggle('is-collapsed', next);
    card.setAttribute('data-mcp-collapsed', next ? '1' : '0');
    const btn = card.querySelector('.mcp-collapse-toggle-btn');
    if (btn) {
      btn.setAttribute('aria-expanded', next ? 'false' : 'true');
      btn.textContent = next ? '▸ Reveal' : '▾ Collapse';
      btn.title = next ? 'Reveal media preview' : 'Collapse media preview';
    }
    if (next) {
      for (const mediaNode of card.querySelectorAll('video, audio')) {
        try { mediaNode.pause?.(); } catch {}
      }
    }
    if (typeof card._mcpOnCollapseChange === 'function') {
      try { card._mcpOnCollapseChange(next); } catch {}
    }
    if (persist) {
      const prefKey = card.getAttribute('data-mcp-collapse-key') || card.getAttribute('data-studio-key') || card.getAttribute('data-media-key') || '';
      writeSavedMediaCollapsed(prefKey, next);
    }
    const resp = card.closest(RESPONSE_SELECTOR) || card.parentElement?.closest?.(RESPONSE_SELECTOR) || card.parentElement;
    if (resp) refreshTurnMediaControlSummary(resp);
  }

  function attachCollapsibleHeaderToCard(card, { prefKey = '', studioHeader = null, titleText = 'Media Preview' } = {}) {
    if (!card || card.querySelector('.mcp-collapse-toggle-btn')) return;
    if (prefKey) card.setAttribute('data-mcp-collapse-key', prefKey);
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'mcp-collapse-toggle-btn';
    toggleBtn.setAttribute('aria-expanded', 'true');
    toggleBtn.textContent = '▾ Collapse';
    toggleBtn.title = 'Collapse media preview';
    toggleBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setMediaCardCollapsed(card, !card.classList.contains('is-collapsed'), true);
    });

    if (studioHeader) {
      const metaNode = studioHeader.querySelector('.mcp-studio-meta');
      const rightWrap = document.createElement('span');
      rightWrap.className = 'mcp-studio-header-right';
      if (metaNode) {
        metaNode.replaceWith(rightWrap);
        rightWrap.append(metaNode, toggleBtn);
      } else {
        rightWrap.appendChild(toggleBtn);
        studioHeader.appendChild(rightWrap);
      }
      card._mcpHeaderControlsHost = rightWrap;
      studioHeader.addEventListener('click', (ev) => {
        if (ev.target && ev.target.closest('button, a, input, select')) return;
        setMediaCardCollapsed(card, !card.classList.contains('is-collapsed'), true);
      });
    } else {
      const hdr = document.createElement('div');
      hdr.className = 'mcp-media-card-header';
      const ttl = document.createElement('span');
      ttl.className = 'mcp-media-card-title';
      ttl.textContent = titleText;
      const rightWrap = document.createElement('span');
      rightWrap.className = 'mcp-studio-header-right';
      rightWrap.appendChild(toggleBtn);
      card._mcpHeaderControlsHost = rightWrap;
      hdr.append(ttl, rightWrap);
      hdr.addEventListener('click', (ev) => {
        if (ev.target && ev.target.closest('button, a, input, select')) return;
        setMediaCardCollapsed(card, !card.classList.contains('is-collapsed'), true);
      });
      card.insertBefore(hdr, card.firstChild);
    }

    if (readSavedMediaCollapsed(prefKey)) {
      setMediaCardCollapsed(card, true, false);
    }
  }

  function deriveGuiOrigin() {
    try {
      const u = new URL(NUDGE_URL, location.origin);
      if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(u.origin)) {
        return u.origin;
      }
    } catch {}
    return 'http://127.0.0.1:8788';
  }

  function deriveAnnotateUrl() {
    try {
      const u = new URL(NUDGE_URL, location.origin);
      u.search = '';
      if (u.pathname.endsWith('/nudge')) {
        u.pathname = u.pathname.slice(0, -6) + '/annotate';
        return u.toString();
      }
    } catch {}
    return 'http://127.0.0.1:8788/api/autopilot/annotate';
  }

  async function submitAnnotationPayload(payload) {
    const annotateUrl = deriveAnnotateUrl();
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try {
        const extRes = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: 'MCP_SUBMIT_ANNOTATION', url: annotateUrl, payload }, (resp) => resolve(resp || null));
        });
        if (extRes && extRes.ok) return extRes;
      } catch {}
    }
    const res = await fetch(annotateUrl, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw Error(data?.error || `HTTP ${res.status}`);
    return data;
  }

  function formatAnnotTimestamp(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const rem = (s - m * 60).toFixed(2).padStart(5, '0');
    return `${String(m).padStart(2, '0')}:${rem}`;
  }

  async function loadImgFromDataUri(dataUri) {
    return new Promise((resolve) => {
      if (!dataUri || typeof dataUri !== 'string') return resolve(null);
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => resolve(null);
      im.src = dataUri;
    });
  }

  function wrapCanvasTextLines(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return ['(selected area)'];
    const lines = [];
    let cur = words[0];
    for (let i = 1; i < words.length; i++) {
      const cand = cur + ' ' + words[i];
      if (ctx.measureText(cand).width <= maxWidth) {
        cur = cand;
      } else {
        lines.push(cur);
        cur = words[i];
      }
    }
    lines.push(cur);
    return lines.slice(0, 4);
  }

  async function buildAnnotatedCompositePng({ baseSnapshotDataUri = '', annotations = [], overallComment = '', titleLabel = 'Media Feedback' } = {}) {
    const groups = [];
    const groupMap = new Map();
    for (let i = 0; i < annotations.length; i++) {
      const a = annotations[i];
      a.index = i + 1;
      const gKey = a.viewKey || 'default';
      if (!groupMap.has(gKey)) {
        const g = { key: gKey, snapUri: a.snapshotDataUri || baseSnapshotDataUri, viewLabel: a.viewLabel || '', items: [] };
        groupMap.set(gKey, g);
        groups.push(g);
      }
      groupMap.get(gKey).items.push(a);
    }
    if (!groups.length) {
      groups.push({ key: 'default', snapUri: baseSnapshotDataUri, viewLabel: '', items: [] });
    }

    const loadedViews = [];
    const targetW = 1280;
    for (const g of groups) {
      const im = await loadImgFromDataUri(g.snapUri || baseSnapshotDataUri);
      const natW = im?.naturalWidth || im?.width || 1280;
      const natH = im?.naturalHeight || im?.height || 720;
      const drawW = Math.max(640, Math.min(targetW, natW));
      const drawH = Math.max(240, Math.round(natH * (drawW / Math.max(1, natW))));
      loadedViews.push({ ...g, im, drawW, drawH });
    }

    const canvasW = Math.max(...loadedViews.map((v) => v.drawW), 880);
    const measureCanvas = document.createElement('canvas');
    const mCtx = measureCanvas.getContext('2d');
    mCtx.font = '600 14px system-ui, -apple-system, sans-serif';

    const commentBlocks = annotations.map((a) => {
      const metaParts = [];
      if (a.timestampSec !== null && a.timestampSec !== undefined && a.timestampSec !== '') {
        metaParts.push(`t=${formatAnnotTimestamp(a.timestampSec)}`);
      }
      if (a.pixelRect?.w > 0) {
        metaParts.push(`px=[${a.pixelRect.x},${a.pixelRect.y},${a.pixelRect.w}x${a.pixelRect.h}]`);
      } else if (a.normRect) {
        metaParts.push(`area=[${Math.round(a.normRect.x * 100)}%,${Math.round(a.normRect.y * 100)}%,${Math.round(a.normRect.w * 100)}%x${Math.round(a.normRect.h * 100)}%]`);
      }
      if (a.threeD?.mesh) metaParts.push(`mesh=${a.threeD.mesh}`);
      if (Array.isArray(a.threeD?.xyz)) metaParts.push(`xyz=(${a.threeD.xyz.join(',')})`);
      const prefix = `#${a.index}${metaParts.length ? ' [' + metaParts.join(' · ') + ']' : ''}: `;
      const lines = wrapCanvasTextLines(mCtx, prefix + (a.comment || '(selected area)'), canvasW - 64);
      return { index: a.index, lines, rowH: 16 + lines.length * 20 };
    });

    const overallClean = String(overallComment || '').trim();
    const overallLines = overallClean ? wrapCanvasTextLines(mCtx, 'Overall Note: ' + overallClean, canvasW - 64) : [];
    const overallH = overallLines.length ? (18 + overallLines.length * 20) : 0;
    const viewsTotalH = loadedViews.reduce((acc, v) => acc + v.drawH + (loadedViews.length > 1 || v.viewLabel ? 30 : 0) + 12, 0);
    const commentsTotalH = commentBlocks.reduce((acc, b) => acc + b.rowH + 8, 0) + overallH + 64;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = canvasW;
    outCanvas.height = viewsTotalH + commentsTotalH;
    const ctx = outCanvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);

    let yCursor = 8;
    for (const v of loadedViews) {
      if (loadedViews.length > 1 || v.viewLabel) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(12, yCursor, canvasW - 24, 26);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(12, yCursor, canvasW - 24, 26);
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 13px Consolas, monospace';
        ctx.fillText(v.viewLabel || titleLabel, 22, yCursor + 18);
        yCursor += 30;
      }
      const xOff = Math.round((canvasW - v.drawW) * 0.5);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(xOff, yCursor, v.drawW, v.drawH);
      if (v.im) {
        try { ctx.drawImage(v.im, xOff, yCursor, v.drawW, v.drawH); } catch {}
      }
      for (const a of v.items) {
        const pts = (Array.isArray(a.normPoints) && a.normPoints.length >= 3)
          ? a.normPoints
          : [
              { x: Number(a.normRect?.x) || 0, y: Number(a.normRect?.y) || 0 },
              { x: (Number(a.normRect?.x) || 0) + Math.max(0.02, Number(a.normRect?.w) || 0.06), y: Number(a.normRect?.y) || 0 },
              { x: (Number(a.normRect?.x) || 0) + Math.max(0.02, Number(a.normRect?.w) || 0.06), y: (Number(a.normRect?.y) || 0) + Math.max(0.02, Number(a.normRect?.h) || 0.06) },
              { x: Number(a.normRect?.x) || 0, y: (Number(a.normRect?.y) || 0) + Math.max(0.02, Number(a.normRect?.h) || 0.06) }
            ];
        ctx.beginPath();
        pts.forEach((p, pi) => {
          const px = xOff + p.x * v.drawW;
          const py = yCursor + p.y * v.drawH;
          if (pi === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.stroke();

        pts.forEach((p) => {
          const px = xOff + p.x * v.drawW;
          const py = yCursor + p.y * v.drawH;
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = 1;
          ctx.stroke();
        });

        const bx = xOff + pts[0].x * v.drawW;
        const by = yCursor + pts[0].y * v.drawH;
        const tagTxt = '#' + a.index;
        ctx.font = '700 12px Consolas, monospace';
        const tw = Math.max(28, Math.ceil(ctx.measureText(tagTxt).width) + 12);
        const ty = by >= yCursor + 20 ? by - 20 : by + 2;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(bx, ty, tw, 18);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, ty, tw, 18);
        ctx.fillStyle = '#000000';
        ctx.fillText(tagTxt, bx + 5, ty + 13);
      }
      yCursor += v.drawH + 12;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(12, yCursor, canvasW - 24, 32);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.strokeRect(12, yCursor, canvasW - 24, 32);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 13.5px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Annotated Feedback • ${titleLabel} (${annotations.length} region${annotations.length === 1 ? '' : 's'})`, 22, yCursor + 21);
    yCursor += 40;

    for (const blk of commentBlocks) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(16, yCursor, canvasW - 32, blk.rowH);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(16, yCursor, canvasW - 32, blk.rowH);
      ctx.fillStyle = '#000000';
      ctx.font = '600 14px system-ui, -apple-system, sans-serif';
      blk.lines.forEach((ln, li) => {
        ctx.fillText(ln, 28, yCursor + 22 + li * 20);
      });
      yCursor += blk.rowH + 8;
    }

    if (overallLines.length) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(16, yCursor, canvasW - 32, overallH);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(16, yCursor, canvasW - 32, overallH);
      ctx.fillStyle = '#000000';
      ctx.font = '600 14px system-ui, -apple-system, sans-serif';
      overallLines.forEach((ln, li) => {
        ctx.fillText(ln, 28, yCursor + 22 + li * 20);
      });
    }

    const dataUri = outCanvas.toDataURL('image/png');
    return {
      dataUri,
      base64: dataUri.replace(/^data:image\/png;base64,/, ''),
      width: outCanvas.width,
      height: outCanvas.height
    };
  }

  function tryAttachPngToGeminiComposer(editor, base64Png, fileName) {
    if (!editor || !base64Png || typeof DataTransfer === 'undefined' || typeof File === 'undefined') return false;
    try {
      const bin = atob(base64Png);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const file = new File([u8], fileName || 'annotated_feedback.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const prevInserting = inserting;
      inserting = true;
      try {
        editor.focus();
        if (typeof ClipboardEvent === 'function') {
          const pasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
          editor.dispatchEvent(pasteEv);
        }
      } finally {
        inserting = prevInserting;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function dispatchAnnotationToCloudAgent({
    mediaKind = 'image',
    sourcePath = '',
    workspace = '',
    peerNode = false,
    fileName = 'media.png',
    annotations = [],
    overallComment = '',
    baseSnapshotDataUri = '',
    sendImmediately = true
  } = {}) {
    const composite = await buildAnnotatedCompositePng({
      baseSnapshotDataUri,
      annotations,
      overallComment,
      titleLabel: fileName || sourcePath || 'Media'
    });
    const saved = await submitAnnotationPayload({
      fileBaseName: fileName || sourcePath || 'media',
      sourcePath,
      mediaKind,
      workspace,
      peerNode,
      imageBase64: composite.base64,
      annotations,
      overallComment,
      nudgeCloud: false,
      conversationId: currentConversationId || ''
    });

    let editor = findPromptEditor();
    let submitted = false;
    if (editor) {
      const targetConns = peerNode
        ? ['Local MCP 2']
        : detectActiveConnectors();
      editor = await ensureMcpMentions(editor, targetConns) || editor;
      const attachName = (saved.annotatedImagePath || 'annotated_feedback.png').split('/').pop();
      tryAttachPngToGeminiComposer(editor, composite.base64, attachName);
      await delay(180, true);
      editor = findPromptEditor() || editor;
      const existingTxt = editorText(editor);
      const finalPrompt = existingTxt
        ? `${existingTxt}\n\n${saved.feedbackPrompt}`
        : saved.feedbackPrompt;
      insertProceed(editor, finalPrompt);

      if (sendImmediately && !generating()) {
        await delay(280, true);
        editor = findPromptEditor() || editor;
        const composerRoot = editor?.closest?.(COMPOSER_SELECTOR) || editor?.parentElement || document;
        let sendBtns = [...(composerRoot.querySelectorAll?.('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]') || [])].filter(enabled);
        if (!sendBtns.length) {
          sendBtns = [...document.querySelectorAll('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]')].filter(enabled);
        }
        const sendBtn = sendBtns[sendBtns.length - 1];
        if (sendBtn) {
          triggerClick(sendBtn);
          submitted = true;
        }
      }
    }
    return { ...saved, compositeDataUri: composite.dataUri, submitted };
  }

  function attachInteractiveAnnotatorToCard(card, opts = {}) {
    if (!card || card.getAttribute('data-mcp-annotator-bound') === '1') return;
    card.setAttribute('data-mcp-annotator-bound', '1');
    const {
      mediaKind = 'image',
      stageEl = null,
      fileName = 'media',
      sourcePath = '',
      workspace = '',
      peerNode = false,
      captureSnapshot = null,
      enrichRegion = null,
      onSelectRegion = null
    } = opts;

    const hostControls = card._mcpHeaderControlsHost || card.querySelector('.mcp-studio-header-right');
    if (!hostControls || !stageEl) return;

    let selecting = false;
    let overlayEl = null;
    let panelEl = null;
    let overallInputEl = null;
    let statusMsgEl = null;
    let lastStatusText = '';
    let draftPoints = [];
    let cursorNorm = null;
    let dragRectPreview = null;
    const annotations = [];

    const annotBtn = document.createElement('button');
    annotBtn.type = 'button';
    annotBtn.className = 'mcp-annot-toggle-btn';
    annotBtn.setAttribute('aria-pressed', 'false');
    annotBtn.textContent = '✎ Select & Comment';
    annotBtn.title = 'Click points to connect dots around an area (or drag), add comments, and send to Cloud Agent';

    const commitPolygonPoints = async (pts, boundsRect, shapeKind = 'polygon') => {
      if (!Array.isArray(pts) || pts.length < 3) return;
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const minX = Math.max(0, Math.min(...xs));
      const maxX = Math.min(1, Math.max(...xs));
      const minY = Math.max(0, Math.min(...ys));
      const maxY = Math.min(1, Math.max(...ys));
      const normRect = {
        x: Number(minX.toFixed(4)),
        y: Number(minY.toFixed(4)),
        w: Number(Math.max(0.01, maxX - minX).toFixed(4)),
        h: Number(Math.max(0.01, maxY - minY).toFixed(4))
      };
      const normPoints = pts.map((p) => ({
        x: Number(Math.max(0, Math.min(1, p.x)).toFixed(4)),
        y: Number(Math.max(0, Math.min(1, p.y)).toFixed(4))
      }));
      const r = boundsRect || overlayEl?.getBoundingClientRect() || { width: 800, height: 600 };
      const snap = typeof captureSnapshot === 'function'
        ? await captureSnapshot()
        : { dataUri: '', nativeWidth: Math.round(r.width), nativeHeight: Math.round(r.height), timestampSec: null, viewKey: 'default', viewLabel: '' };
      const extra = typeof enrichRegion === 'function' ? (await enrichRegion(normRect, snap)) || {} : {};
      const natW = Number(snap?.nativeWidth) || Math.round(r.width) || 800;
      const natH = Number(snap?.nativeHeight) || Math.round(r.height) || 600;
      const pixelPoints = normPoints.map((p) => ({
        x: Math.round(p.x * natW),
        y: Math.round(p.y * natH)
      }));
      annotations.push({
        index: annotations.length + 1,
        comment: '',
        shape: shapeKind,
        normPoints,
        pixelPoints,
        normRect,
        pixelRect: {
          x: Math.round(normRect.x * natW),
          y: Math.round(normRect.y * natH),
          w: Math.max(1, Math.round(normRect.w * natW)),
          h: Math.max(1, Math.round(normRect.h * natH))
        },
        timestampSec: snap?.timestampSec ?? null,
        snapshotDataUri: snap?.dataUri || '',
        viewKey: extra.viewKey || snap?.viewKey || 'default',
        viewLabel: extra.viewLabel || snap?.viewLabel || '',
        threeD: extra.threeD || null
      });
      draftPoints = [];
      cursorNorm = null;
      dragRectPreview = null;
      syncBoxesVisibility();
      renderPanel(true);
    };

    const syncBoxesVisibility = () => {
      if (!overlayEl) return;
      overlayEl.replaceChildren();
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'mcp-annot-svg');
      svg.setAttribute('viewBox', '0 0 1000 1000');
      svg.setAttribute('preserveAspectRatio', 'none');

      const vid = mediaKind === 'video' ? stageEl.querySelector('video') : null;
      const curT = vid ? Number(vid.currentTime || 0) : null;
      annotations.forEach((a, idx) => {
        a.index = idx + 1;
        if (vid && a.timestampSec !== null && Math.abs(curT - a.timestampSec) > 0.35 && !selecting) {
          return;
        }
        const pts = (Array.isArray(a.normPoints) && a.normPoints.length >= 3)
          ? a.normPoints
          : [
              { x: a.normRect.x, y: a.normRect.y },
              { x: a.normRect.x + a.normRect.w, y: a.normRect.y },
              { x: a.normRect.x + a.normRect.w, y: a.normRect.y + a.normRect.h },
              { x: a.normRect.x, y: a.normRect.y + a.normRect.h }
            ];
        const poly = document.createElementNS(svgNS, 'polygon');
        poly.setAttribute('points', pts.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' '));
        poly.setAttribute('fill', 'rgba(255, 255, 255, 0.05)');
        poly.setAttribute('stroke', '#000000');
        poly.setAttribute('stroke-width', '1');
        poly.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(poly);

        pts.forEach((p) => {
          const dot = document.createElement('span');
          dot.className = 'mcp-annot-dot';
          dot.style.left = `${(p.x * 100).toFixed(2)}%`;
          dot.style.top = `${(p.y * 100).toFixed(2)}%`;
          overlayEl.appendChild(dot);
        });

        const tag = document.createElement('span');
        tag.className = 'mcp-annot-box-tag';
        tag.style.left = `${(pts[0].x * 100).toFixed(2)}%`;
        tag.style.top = `${Math.max(3, pts[0].y * 100).toFixed(2)}%`;
        tag.textContent = `#${a.index}`;
        overlayEl.appendChild(tag);
      });

      if (dragRectPreview) {
        const { nx0, ny0, nx1, ny1 } = dragRectPreview;
        const poly = document.createElementNS(svgNS, 'polygon');
        poly.setAttribute('points', `${(nx0 * 1000).toFixed(1)},${(ny0 * 1000).toFixed(1)} ${(nx1 * 1000).toFixed(1)},${(ny0 * 1000).toFixed(1)} ${(nx1 * 1000).toFixed(1)},${(ny1 * 1000).toFixed(1)} ${(nx0 * 1000).toFixed(1)},${(ny1 * 1000).toFixed(1)}`);
        poly.setAttribute('fill', 'rgba(255, 255, 255, 0.04)');
        poly.setAttribute('stroke', '#000000');
        poly.setAttribute('stroke-width', '1');
        poly.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(poly);
      } else if (draftPoints.length > 0) {
        const chain = cursorNorm ? [...draftPoints, cursorNorm] : draftPoints;
        const pl = document.createElementNS(svgNS, 'polyline');
        pl.setAttribute('points', chain.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' '));
        pl.setAttribute('fill', 'none');
        pl.setAttribute('stroke', '#000000');
        pl.setAttribute('stroke-width', '1');
        pl.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(pl);

        draftPoints.forEach((p, pi) => {
          const dot = document.createElement('span');
          dot.className = pi === 0 ? 'mcp-annot-dot is-start' : 'mcp-annot-dot';
          dot.style.left = `${(p.x * 100).toFixed(2)}%`;
          dot.style.top = `${(p.y * 100).toFixed(2)}%`;
          overlayEl.appendChild(dot);
        });
      }

      overlayEl.insertBefore(svg, overlayEl.firstChild);
    };

    const renderPanel = (focusLast = false) => {
      if (!panelEl) return;
      const shouldOpen = selecting || annotations.length > 0 || draftPoints.length > 0;
      panelEl.classList.toggle('is-open', shouldOpen);
      panelEl.replaceChildren();
      if (!shouldOpen) return;

      const topRow = document.createElement('div');
      topRow.className = 'mcp-annot-row';
      const hint = document.createElement('span');
      hint.style.cssText = 'font-size:12.5px;font-weight:600;color:#000000;flex:1;';
      hint.textContent = draftPoints.length > 0
        ? `Connecting dots (${draftPoints.length} placed) — click next dot, or click 1st dot / Finish Area to close.`
        : (selecting
          ? (mediaKind === '3d' || mediaKind === 'threejs'
            ? 'Click dots on viewport to outline 3D area (click 1st dot to close, or drag; toggle Orbit to rotate).'
            : (mediaKind === 'video'
              ? 'Video paused — click dots on frame to outline area (click 1st dot to close, or drag).'
              : 'Click dots on the image to outline an area (click 1st dot or double-click to close, or drag).'))
          : `Selected Areas (${annotations.length}) — Ready to send to Cloud Agent`);
      topRow.appendChild(hint);

      if (draftPoints.length >= 3) {
        const finishPolyBtn = document.createElement('button');
        finishPolyBtn.type = 'button';
        finishPolyBtn.className = 'mcp-annot-sec-btn';
        finishPolyBtn.textContent = '✓ Finish Area';
        finishPolyBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void commitPolygonPoints(draftPoints.slice(), overlayEl?.getBoundingClientRect(), 'polygon');
        });
        topRow.appendChild(finishPolyBtn);
      }
      if (draftPoints.length > 0) {
        const undoDotBtn = document.createElement('button');
        undoDotBtn.type = 'button';
        undoDotBtn.className = 'mcp-annot-sec-btn';
        undoDotBtn.textContent = 'Undo Dot';
        undoDotBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          draftPoints.pop();
          if (!draftPoints.length) cursorNorm = null;
          syncBoxesVisibility();
          renderPanel(false);
        });
        topRow.appendChild(undoDotBtn);
      }

      if (mediaKind === 'video') {
        const addTsBtn = document.createElement('button');
        addTsBtn.type = 'button';
        addTsBtn.className = 'mcp-annot-cta-btn';
        addTsBtn.textContent = '+ Comment @ Current Time';
        addTsBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const vid = stageEl.querySelector('video');
          if (vid) { try { vid.pause(); } catch {} }
          const r = overlayEl?.getBoundingClientRect() || stageEl.getBoundingClientRect() || { width: 800, height: 450 };
          void commitPolygonPoints([
            { x: 0.02, y: 0.02 },
            { x: 0.98, y: 0.02 },
            { x: 0.98, y: 0.98 },
            { x: 0.02, y: 0.98 }
          ], r, 'timestamp');
        });
        topRow.appendChild(addTsBtn);
      }

      if (mediaKind === '3d' || mediaKind === 'threejs' || mediaKind === 'video') {
        const modeSwitchBtn = document.createElement('button');
        modeSwitchBtn.type = 'button';
        modeSwitchBtn.className = 'mcp-annot-sec-btn';
        modeSwitchBtn.textContent = selecting
          ? (mediaKind === 'video' ? '▶ Play / Scrub Video' : '🔄 Orbit / Interact 3D')
          : '✎ Draw More Regions';
        modeSwitchBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setSelecting(!selecting);
        });
        topRow.appendChild(modeSwitchBtn);
      }
      panelEl.appendChild(topRow);

      let lastInput = null;
      annotations.forEach((a, idx) => {
        a.index = idx + 1;
        const row = document.createElement('div');
        row.className = 'mcp-annot-row';
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mcp-annot-chip';
        chip.style.cursor = 'pointer';
        const subMeta = [];
        if (a.timestampSec !== null && a.timestampSec !== undefined) subMeta.push(`⏱ ${formatAnnotTimestamp(a.timestampSec)}`);
        if (a.threeD?.mesh) subMeta.push(`🧊 ${a.threeD.mesh}`);
        chip.textContent = `#${a.index}${subMeta.length ? ' · ' + subMeta.join(' ') : ''}`;
        chip.title = 'Click to focus this region';
        chip.addEventListener('click', () => {
          if (typeof onSelectRegion === 'function') onSelectRegion(a);
          syncBoxesVisibility();
        });

        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'mcp-annot-input';
        inp.placeholder = `Comment for region #${a.index} (what should the agent change here?)…`;
        inp.value = a.comment || '';
        inp.addEventListener('input', () => { a.comment = inp.value; });
        lastInput = inp;

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'mcp-annot-sec-btn';
        delBtn.textContent = '✕';
        delBtn.title = `Remove region #${a.index}`;
        delBtn.addEventListener('click', () => {
          annotations.splice(idx, 1);
          syncBoxesVisibility();
          renderPanel(false);
        });
        row.append(chip, inp, delBtn);
        panelEl.appendChild(row);
      });

      if (annotations.length > 0) {
        const noteRow = document.createElement('div');
        noteRow.className = 'mcp-annot-row';
        if (!overallInputEl) {
          overallInputEl = document.createElement('input');
          overallInputEl.type = 'text';
          overallInputEl.className = 'mcp-annot-input';
          overallInputEl.placeholder = 'Optional overall task instruction for Cloud Agent…';
        }
        noteRow.appendChild(overallInputEl);
        panelEl.appendChild(noteRow);

        const ctaRow = document.createElement('div');
        ctaRow.className = 'mcp-annot-row';

        const sendNowBtn = document.createElement('button');
        sendNowBtn.type = 'button';
        sendNowBtn.className = 'mcp-annot-cta-btn';
        sendNowBtn.textContent = '🚀 Send to Cloud Agent';

        const queueBtn = document.createElement('button');
        queueBtn.type = 'button';
        queueBtn.className = 'mcp-annot-sec-btn';
        queueBtn.textContent = '↳ Queue in Prompt';

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'mcp-annot-sec-btn';
        clearBtn.textContent = 'Clear';
        clearBtn.addEventListener('click', () => {
          annotations.length = 0;
          draftPoints = [];
          cursorNorm = null;
          dragRectPreview = null;
          lastStatusText = '';
          if (overallInputEl) overallInputEl.value = '';
          syncBoxesVisibility();
          renderPanel(false);
        });

        statusMsgEl = document.createElement('span');
        statusMsgEl.className = 'mcp-annot-status';
        statusMsgEl.style.cssText = 'font-size:12px;font-weight:700;color:#000000;';
        statusMsgEl.textContent = lastStatusText;

        const handleDispatch = async (sendImmediately) => {
          sendNowBtn.disabled = true;
          queueBtn.disabled = true;
          lastStatusText = 'Compositing annotated file & sending…';
          statusMsgEl.textContent = lastStatusText;
          try {
            const baseSnap = annotations[0]?.snapshotDataUri || (typeof captureSnapshot === 'function' ? (await captureSnapshot())?.dataUri : '');
            const resolvedWs = workspace || inferTurnWorkspace(card.closest(RESPONSE_SELECTOR)) || inferConversationWorkspace() || bridgeActiveWorkspace || 'mcp';
            const res = await dispatchAnnotationToCloudAgent({
              mediaKind,
              sourcePath: sourcePath || fileName,
              workspace: resolvedWs,
              peerNode,
              fileName,
              annotations: annotations.map((x) => ({ ...x })),
              overallComment: overallInputEl?.value || '',
              baseSnapshotDataUri: baseSnap,
              sendImmediately
            });
            lastStatusText = res.submitted
              ? `✓ Sent ${res.annotatedImagePath} to Cloud Agent!`
              : `✓ Saved ${res.annotatedImagePath} & queued in prompt box!`;
            setSelecting(false);
            if (statusMsgEl) statusMsgEl.textContent = lastStatusText;
          } catch (err) {
            lastStatusText = `Error: ${err?.message || err}`;
            if (statusMsgEl) statusMsgEl.textContent = lastStatusText;
          } finally {
            sendNowBtn.disabled = false;
            queueBtn.disabled = false;
          }
        };

        sendNowBtn.addEventListener('click', () => void handleDispatch(true));
        queueBtn.addEventListener('click', () => void handleDispatch(false));

        ctaRow.append(sendNowBtn, queueBtn, clearBtn, statusMsgEl);
        panelEl.appendChild(ctaRow);
      }

      if (focusLast && lastInput) {
        setTimeout(() => { try { lastInput.focus(); } catch {} }, 20);
      }
    };

    const ensureOverlayAndPanelMounted = () => {
      if (!overlayEl) {
        if (getComputedStyle(stageEl).position === 'static') {
          stageEl.style.position = 'relative';
        }
        overlayEl = document.createElement('div');
        overlayEl.className = 'mcp-annot-overlay';
        if (mediaKind === 'video') {
          overlayEl.style.bottom = '46px';
        }
        let pressState = null;

        overlayEl.addEventListener('pointerdown', (ev) => {
          if (!selecting || ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          const rect = overlayEl.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          try { overlayEl.setPointerCapture(ev.pointerId); } catch {}
          pressState = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false, rect };
        });

        overlayEl.addEventListener('pointermove', (ev) => {
          if (!selecting) return;
          const rect = pressState?.rect || overlayEl.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const cx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const cy = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
          if (pressState && ev.pointerId === pressState.id && draftPoints.length === 0) {
            if (Math.hypot(ev.clientX - pressState.x0, ev.clientY - pressState.y0) >= 6) {
              pressState.moved = true;
              const x1 = Math.max(rect.left, Math.min(rect.right, ev.clientX));
              const y1 = Math.max(rect.top, Math.min(rect.bottom, ev.clientY));
              dragRectPreview = {
                nx0: Math.max(0, Math.min(1, (Math.min(pressState.x0, x1) - rect.left) / rect.width)),
                ny0: Math.max(0, Math.min(1, (Math.min(pressState.y0, y1) - rect.top) / rect.height)),
                nx1: Math.max(0, Math.min(1, (Math.max(pressState.x0, x1) - rect.left) / rect.width)),
                ny1: Math.max(0, Math.min(1, (Math.max(pressState.y0, y1) - rect.top) / rect.height))
              };
              syncBoxesVisibility();
              return;
            }
          }
          if (draftPoints.length > 0) {
            cursorNorm = { x: cx, y: cy };
            syncBoxesVisibility();
          }
        });

        const handlePointerUp = async (ev) => {
          if (!pressState || ev.pointerId !== pressState.id) return;
          const r = pressState.rect;
          const wasDrag = pressState.moved && draftPoints.length === 0;
          const px0 = pressState.x0;
          const py0 = pressState.y0;
          pressState = null;
          dragRectPreview = null;

          const x1 = Math.max(r.left, Math.min(r.right, ev.clientX));
          const y1 = Math.max(r.top, Math.min(r.bottom, ev.clientY));

          if (wasDrag) {
            const nx0 = Math.max(0, Math.min(1, (Math.min(px0, x1) - r.left) / r.width));
            const ny0 = Math.max(0, Math.min(1, (Math.min(py0, y1) - r.top) / r.height));
            const nx1 = Math.max(0, Math.min(1, (Math.max(px0, x1) - r.left) / r.width));
            const ny1 = Math.max(0, Math.min(1, (Math.max(py0, y1) - r.top) / r.height));
            await commitPolygonPoints([
              { x: nx0, y: ny0 },
              { x: nx1, y: ny0 },
              { x: nx1, y: ny1 },
              { x: nx0, y: ny1 }
            ], r, 'rect');
            return;
          }

          const pt = {
            x: Math.max(0, Math.min(1, (x1 - r.left) / r.width)),
            y: Math.max(0, Math.min(1, (y1 - r.top) / r.height))
          };
          if (draftPoints.length >= 3) {
            const distStartPx = Math.hypot((pt.x - draftPoints[0].x) * r.width, (pt.y - draftPoints[0].y) * r.height);
            if (distStartPx <= 14 || ev.detail >= 2) {
              await commitPolygonPoints(draftPoints.slice(), r, 'polygon');
              return;
            }
          }
          const prevPt = draftPoints[draftPoints.length - 1];
          if (!prevPt || Math.hypot((pt.x - prevPt.x) * r.width, (pt.y - prevPt.y) * r.height) > 2) {
            draftPoints.push(pt);
            cursorNorm = pt;
          }
          syncBoxesVisibility();
          renderPanel(false);
        };

        overlayEl.addEventListener('pointerup', (ev) => { void handlePointerUp(ev); });
        overlayEl.addEventListener('pointercancel', () => {
          pressState = null;
          dragRectPreview = null;
          syncBoxesVisibility();
        });
        document.addEventListener('keydown', (ev) => {
          if (!selecting || !draftPoints.length) return;
          if (ev.key === 'Enter' && draftPoints.length >= 3) {
            ev.preventDefault();
            void commitPolygonPoints(draftPoints.slice(), overlayEl?.getBoundingClientRect(), 'polygon');
          } else if (ev.key === 'Escape') {
            draftPoints = [];
            cursorNorm = null;
            syncBoxesVisibility();
            renderPanel(false);
          }
        });
        stageEl.appendChild(overlayEl);

        if (mediaKind === 'video') {
          const vid = stageEl.querySelector('video');
          if (vid) vid.addEventListener('timeupdate', () => syncBoxesVisibility());
        }
      }
      if (!panelEl) {
        panelEl = document.createElement('div');
        panelEl.className = 'mcp-annot-panel';
        card.appendChild(panelEl);
      }
    };

    const setSelecting = (next) => {
      selecting = Boolean(next);
      if (!selecting) {
        draftPoints = [];
        cursorNorm = null;
        dragRectPreview = null;
      }
      if (selecting && card.classList.contains('is-collapsed')) {
        setMediaCardCollapsed(card, false, true);
      }
      ensureOverlayAndPanelMounted();
      annotBtn.setAttribute('aria-pressed', selecting ? 'true' : 'false');
      annotBtn.textContent = selecting ? '✓ Selecting Area' : (annotations.length ? `✎ Edit (${annotations.length})` : '✎ Select & Comment');
      overlayEl.classList.toggle('is-selecting', selecting);
      if (selecting && mediaKind === 'video') {
        const vid = stageEl.querySelector('video');
        if (vid) { try { vid.pause(); } catch {} }
      }
      syncBoxesVisibility();
      renderPanel(false);
    };

    annotBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setSelecting(!selecting);
    });

    hostControls.insertBefore(annotBtn, hostControls.firstChild);
    card._mcpAnnotator = {
      annotations,
      setSelecting,
      getAnnotations: () => annotations.slice()
    };
  }

  function syncTurnMediaControls(responseEl) {
    if (!responseEl) return;
    const cards = [...responseEl.querySelectorAll('.mcp-inline-media-card')];
    let bar = responseEl.querySelector('.mcp-media-turn-controls');
    if (cards.length < 2) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'mcp-inline-media-gallery mcp-media-turn-controls';
      const lbl = document.createElement('span');
      lbl.className = 'mcp-media-turn-label';
      const actions = document.createElement('div');
      actions.className = 'mcp-media-turn-actions';

      const mkGroupBtn = (txt, collapseTarget) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mcp-collapse-toggle-btn';
        b.setAttribute('aria-expanded', collapseTarget ? 'true' : 'false');
        b.textContent = txt;
        b.addEventListener('click', () => {
          for (const c of responseEl.querySelectorAll('.mcp-inline-media-card')) {
            setMediaCardCollapsed(c, collapseTarget, true);
          }
          refreshTurnMediaControlSummary(responseEl);
        });
        return b;
      };
      actions.append(
        mkGroupBtn('▾ Collapse All', true),
        mkGroupBtn('▸ Reveal All', false)
      );
      bar.append(lbl, actions);
      const firstAnchor = cards[0].closest('.mcp-inline-media-gallery:not(.mcp-media-turn-controls)') || cards[0];
      if (firstAnchor && firstAnchor.parentNode) {
        firstAnchor.parentNode.insertBefore(bar, firstAnchor);
      } else {
        responseEl.appendChild(bar);
      }
    }
    refreshTurnMediaControlSummary(responseEl);
  }

  function toLoopbackMediaUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, location.origin);
      if (parsed.pathname.startsWith('/media/') && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        return 'http://127.0.0.1:8787' + parsed.pathname + parsed.search;
      }
    } catch {}
    return null;
  }

  function toGuiMediaUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, location.origin);
      const idx = parsed.pathname.indexOf('/media/');
      if (idx >= 0) {
        let rel = decodeURIComponent(parsed.pathname.slice(idx + 7));
        const parts = rel.split('/');
        if (parts.length > 1 && /^[a-f0-9]{32,64}$/i.test(parts[0])) rel = parts.slice(1).join('/');
        const qp = new URLSearchParams();
        qp.set('path', rel);
        for (const k of ['ws', 'hq', 'hd', 'full', 'raw', 'preview', 'quality', 'maxDim', 'node']) {
          const v = parsed.searchParams.get(k);
          if (v !== null && v !== '') qp.set(k, v);
        }
        return 'http://127.0.0.1:8788/api/media?' + qp.toString();
      }
    } catch {}
    return null;
  }

  function urlHasExplicitQuality(rawUrl) {
    return typeof rawUrl === 'string' && /[?&](?:full=1|raw=1|hq=1|hd=1|preview=0|quality=(?:hq|hd|high|uhd|4k|full|raw|original|lossless)|maxDim=\d+)/i.test(rawUrl);
  }

  function inferMediaQualityRank(rawUrl, meta = null) {
    const mq = String(meta?.mediaQuality || '').toLowerCase();
    if (mq === 'full' || meta?.fullImageHydrated) return 3;
    if (mq === 'hq' || mq === 'hd') return 2;
    if (meta && meta.previewCompressed === false) return 3;
    if (!meta && typeof rawUrl === 'string') {
      if (/[?&](?:full=1|raw=1|preview=0|quality=(?:full|raw|original|lossless))(?:[&#]|$)/i.test(rawUrl)) return 3;
      if (/[?&](?:hq=1|hd=1|quality=(?:hq|hd|high|uhd|4k))(?:[&#]|$)/i.test(rawUrl)) return 2;
    }
    return 1;
  }

  function buildHighResMediaUrl(rawUrl, tier = 'full') {
    const norm = normalizeMediaUrl(rawUrl);
    if (!norm) return '';
    try {
      const u = new URL(norm, location.origin);
      u.searchParams.delete('preview');
      if (tier === 'hq') {
        u.searchParams.delete('full');
        u.searchParams.set('hq', '1');
      } else {
        u.searchParams.delete('hq');
        u.searchParams.set('full', '1');
      }
      return u.toString();
    } catch {
      const clean = norm.replace(/([?&])preview=1(&?)/g, (m, p1, p2) => (p2 ? p1 : ''));
      const param = tier === 'hq' ? 'hq=1' : 'full=1';
      return clean + (clean.includes('?') ? '&' : '?') + param;
    }
  }

  function appendQualityParamsFromRaw(baseUrl, rawQuerySource = '', forcedKind = '') {
    if (!baseUrl) return baseUrl;
    const extras = new URLSearchParams();
    const fk = String(forcedKind || '').toLowerCase();
    if (fk === 'full' || fk === 'raw') extras.set('full', '1');
    else if (fk === 'hq' || fk === 'hd') extras.set('hq', '1');
    const qIdx = String(rawQuerySource || '').indexOf('?');
    if (qIdx >= 0) {
      const sp = new URLSearchParams(String(rawQuerySource).slice(qIdx + 1));
      for (const k of ['hq', 'hd', 'full', 'raw', 'preview', 'quality', 'maxDim']) {
        const v = sp.get(k);
        if (v !== null && v !== '') extras.set(k, v);
      }
    }
    const suffix = extras.toString();
    if (!suffix) return baseUrl;
    try {
      const u = new URL(normalizeMediaUrl(baseUrl), location.origin);
      for (const [k, v] of extras.entries()) {
        if (k === 'full' || k === 'raw' || k === 'hq' || k === 'hd') u.searchParams.delete('preview');
        u.searchParams.set(k, v);
      }
      return baseUrl.startsWith('/') ? (u.pathname + u.search) : u.toString();
    } catch {
      return baseUrl + (baseUrl.includes('?') ? '&' : '?') + suffix;
    }
  }

  function normalizeMediaUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim().replace(/[),.;\]>\x60'"]+$/, '');
    if (!trimmed) return '';
    if (trimmed.startsWith('/media/')) return 'http://127.0.0.1:8787' + trimmed;
    if (trimmed.startsWith('/api/media')) return 'http://127.0.0.1:8788' + trimmed;
    return trimmed;
  }

  function canonicalMediaKey(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    const norm = normalizeMediaUrl(rawUrl);
    try {
      const u = new URL(norm, location.origin);
      const ws = (u.searchParams.get('ws') || '').trim();
      const wsSuffix = ws ? ('?ws=' + encodeURIComponent(ws)) : '';
      const idx = u.pathname.indexOf('/media/');
      if (idx >= 0) {
        let rel = decodeURIComponent(u.pathname.slice(idx + 7)).replaceAll('\\', '/').replace(/^\/+/, '');
        const parts = rel.split('/');
        if (parts.length > 1 && /^[a-f0-9]{32,64}$/i.test(parts[0])) rel = parts.slice(1).join('/');
        return '/media/' + rel + wsSuffix;
      }
      if (u.pathname === '/api/media') {
        const p = (u.searchParams.get('path') || '').replaceAll('\\', '/').replace(/^\/+/, '');
        if (p) return '/media/' + p + wsSuffix;
      }
    } catch {}
    return norm;
  }

  function getCachedDataUri(urlOrKey) {
    if (!urlOrKey) return null;
    const direct = mediaDataUriCache.get(urlOrKey);
    if (direct) return direct;
    if (urlHasExplicitQuality(urlOrKey)) return null;
    const mKey = canonicalMediaKey(urlOrKey);
    return mKey ? (mediaDataUriCache.get(mKey) || null) : null;
  }

  const MAX_DATA_URI_CACHE_ENTRIES = 8;
  const MAX_DATA_URI_TOTAL_CHARS = 12 * 1024 * 1024;
  const MAX_MEDIA_PATH_CACHE_ENTRIES = 32;
  const MAX_MEDIA_BLOB_CACHE_ENTRIES = 6;
  let mediaDataUriTotalChars = 0;

  function setMediaPathCacheBounded(key, val) {
    if (!key) return;
    if (mediaByPathCache.has(key)) mediaByPathCache.delete(key);
    mediaByPathCache.set(key, val);
    while (mediaByPathCache.size > MAX_MEDIA_PATH_CACHE_ENTRIES) {
      const oldest = mediaByPathCache.keys().next().value;
      if (!oldest) break;
      mediaByPathCache.delete(oldest);
    }
  }

  function setCachedDataUri(urlOrKey, dataUri) {
    if (!urlOrKey || typeof dataUri !== 'string' || !dataUri.startsWith('data:')) return;
    const putOne = (k, v) => {
      if (!k) return;
      if (mediaDataUriCache.has(k)) {
        mediaDataUriTotalChars -= (mediaDataUriCache.get(k)?.length || 0);
        mediaDataUriCache.delete(k);
      }
      mediaDataUriCache.set(k, v);
      mediaDataUriTotalChars += v.length;
    };
    const mKey = canonicalMediaKey(urlOrKey);
    if (mKey && !urlHasExplicitQuality(urlOrKey)) {
      putOne(mKey, dataUri);
    } else {
      putOne(urlOrKey, dataUri);
      if (mKey && mKey !== urlOrKey) putOne(mKey, dataUri);
    }
    while (mediaDataUriCache.size > 1 && (mediaDataUriCache.size > MAX_DATA_URI_CACHE_ENTRIES || mediaDataUriTotalChars > MAX_DATA_URI_TOTAL_CHARS)) {
      const oldestKey = mediaDataUriCache.keys().next().value;
      if (!oldestKey) break;
      mediaDataUriTotalChars -= (mediaDataUriCache.get(oldestKey)?.length || 0);
      mediaDataUriCache.delete(oldestKey);
    }
  }

  function isStreamMediaUrl(u) {
    if (typeof u !== 'string' || !u) return false;
    if (/\.(?:mp4|webm|mov|ogv|mp3|wav|ogg)(?:[?&#]|$)/i.test(u)) return true;
    try {
      return /\.(?:mp4|webm|mov|ogv|mp3|wav|ogg)(?:[?&#]|$)/i.test(decodeURIComponent(u));
    } catch {
      return false;
    }
  }

  function isBlobUrlReferencedInDom(blobUrl) {
    if (!blobUrl) return false;
    for (const el of document.querySelectorAll('video, audio, img, a')) {
      if (el.src === blobUrl || el.href === blobUrl || el.getAttribute('data-mcp-bound-src') === blobUrl) return true;
    }
    return false;
  }

  function dataUriToBlobUrl(dataUri, cacheKey = '') {
    if (typeof dataUri !== 'string' || !dataUri.startsWith('data:')) return null;
    try {
      const commaIdx = dataUri.indexOf(',');
      if (commaIdx < 0) return null;
      const header = dataUri.slice(5, commaIdx);
      const mime = header.split(';')[0] || 'application/octet-stream';
      const baseKey = canonicalMediaKey(cacheKey) || cacheKey || dataUri.slice(0, 96);
      const blobCacheKey = `${baseKey}::${mime}::${dataUri.length}::${dataUri.slice(-24)}`;
      if (mediaBlobUrlCache.has(blobCacheKey)) {
        const hit = mediaBlobUrlCache.get(blobCacheKey);
        mediaBlobUrlCache.delete(blobCacheKey);
        mediaBlobUrlCache.set(blobCacheKey, hit);
        return hit;
      }
      const isBase64 = header.includes(';base64');
      const rawPayload = dataUri.slice(commaIdx + 1);
      let bytes;
      if (isBase64) {
        const binStr = atob(rawPayload);
        bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      } else {
        bytes = new TextEncoder().encode(decodeURIComponent(rawPayload));
      }
      const blob = new Blob([bytes], { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      mediaBlobUrlCache.set(blobCacheKey, blobUrl);
      if (mediaBlobUrlCache.size > MAX_MEDIA_BLOB_CACHE_ENTRIES) {
        for (const [oldKey, oldUrl] of [...mediaBlobUrlCache.entries()]) {
          if (mediaBlobUrlCache.size <= MAX_MEDIA_BLOB_CACHE_ENTRIES) break;
          if (!isBlobUrlReferencedInDom(oldUrl)) {
            try { URL.revokeObjectURL(oldUrl); } catch {}
            mediaBlobUrlCache.delete(oldKey);
          }
        }
      }
      return blobUrl;
    } catch {
      return null;
    }
  }

  function applyHydratedDataUriToDom(mediaEl, cleanUrl, dataUri, meta = null) {
    if (!dataUri || !dataUri.startsWith('data:')) return;
    const mKey = canonicalMediaKey(cleanUrl);
    const prevMeta = mKey ? mediaMetaCache.get(mKey) : null;
    const isImageDataUri = dataUri.startsWith('data:image/');
    const isStreamDataUri = dataUri.startsWith('data:video/') || dataUri.startsWith('data:audio/');
    const incomingPreview = Boolean(meta ? meta.previewCompressed : (prevMeta?.previewCompressed && !prevMeta?.fullStreamHydrated && !prevMeta?.fullImageHydrated));
    const incomingImgRank = isImageDataUri ? inferMediaQualityRank(cleanUrl, meta) : 1;
    if (prevMeta?.fullStreamHydrated && incomingPreview) {
      return;
    }
    if (isImageDataUri && (prevMeta?.imageQualityRank || 0) >= 2 && incomingImgRank < (prevMeta?.imageQualityRank || 0)) {
      return;
    }
    setCachedDataUri(cleanUrl, dataUri);
    if (mKey) {
      const nextMeta = { ...(prevMeta || {}), ...(meta || {}) };
      if (isStreamDataUri && !incomingPreview) {
        nextMeta.fullStreamHydrated = true;
        nextMeta.previewCompressed = false;
      }
      if (isImageDataUri) {
        nextMeta.imageQualityRank = Math.max(prevMeta?.imageQualityRank || 0, incomingImgRank);
        if (nextMeta.imageQualityRank >= 3) {
          nextMeta.fullImageHydrated = true;
          nextMeta.previewCompressed = false;
        }
      }
      mediaMetaCache.set(mKey, nextMeta);
    }
    const resolvedMeta = mKey ? mediaMetaCache.get(mKey) : meta;
    const preCardCandidates = new Set([
      ...document.querySelectorAll('.mcp-inline-media-card[data-media-src="' + CSS.escape(cleanUrl) + '"]'),
      ...(mKey ? document.querySelectorAll('.mcp-inline-media-card[data-media-key="' + CSS.escape(mKey) + '"]') : []),
      ...(mKey && stripKeyWs(mKey) !== mKey ? document.querySelectorAll('.mcp-inline-media-card[data-media-key="' + CSS.escape(stripKeyWs(mKey)) + '"]') : [])
    ]);
    const preLinkSelector = mKey
      ? 'a[data-mcp-media-key="' + CSS.escape(mKey) + '"], a[data-mcp-media-link="' + CSS.escape(cleanUrl) + '"]'
      : 'a[data-mcp-media-link="' + CSS.escape(cleanUrl) + '"]';
    const preChatLinks = document.querySelectorAll(preLinkSelector);
    if (!mediaEl && preCardCandidates.size === 0 && preChatLinks.length === 0) {
      return;
    }
    const useBlob = isStreamDataUri
      ? (!isFixture && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function')
      : (!isFixture && location.protocol === 'https:');
    const needsStreamOrLinkBlob = isStreamDataUri
      || (mediaEl && (mediaEl.tagName === 'VIDEO' || mediaEl.tagName === 'AUDIO'))
      || preChatLinks.length > 0
      || [...preCardCandidates].some(c => Boolean(c.querySelector('video, audio')));
    const blobUrl = (useBlob && needsStreamOrLinkBlob) ? dataUriToBlobUrl(dataUri, mKey || cleanUrl) : null;
    const safeGuiHref = toGuiMediaUrl(cleanUrl) || cleanUrl;
    const navHref = blobUrl || (isFixture ? dataUri : safeGuiHref);
    const syncMediaElement = (el) => {
      if (!el) return;
      if (el.tagName === 'VIDEO' && isImageDataUri) {
        if (el.getAttribute('data-mcp-video-quality') === 'full' && !el.error) return;
        const fallbackImg = document.createElement('img');
        fallbackImg.alt = el.getAttribute('data-media-raw-src') || 'Video Storyboard Preview';
        fallbackImg.setAttribute('data-media-raw-src', el.getAttribute('data-media-raw-src') || cleanUrl);
        fallbackImg.src = dataUri;
        fallbackImg.setAttribute('data-mcp-hydrated', 'data-uri');
        el.replaceWith(fallbackImg);
        return;
      }
      const isStreamTag = el.tagName === 'VIDEO' || el.tagName === 'AUDIO';
      if (isStreamTag && el.getAttribute('data-mcp-video-quality') === 'full' && incomingPreview && !el.error) {
        return;
      }
      const targetSrc = isStreamTag
        ? (blobUrl || (isFixture ? dataUri : (dataUriToBlobUrl(dataUri, mKey || cleanUrl) || '')))
        : dataUri;
      if (!targetSrc) return;
      const prevBoundSrc = el.getAttribute('data-mcp-bound-src') || '';
      const currentAttrSrc = el.getAttribute('src') || '';
      if (isStreamTag && (prevBoundSrc === targetSrc || currentAttrSrc === targetSrc) && !el.error) {
        el.setAttribute('data-mcp-bound-src', targetSrc);
        el.style.visibility = '';
        el.style.display = '';
        el.setAttribute('data-mcp-hydrated', 'data-uri');
        return;
      }
      if (isStreamTag && prevBoundSrc && prevBoundSrc !== targetSrc && !el.paused && !el.ended && !el.error) {
        el._mcpPendingFullSrc = targetSrc;
        if (!el.hasAttribute('data-mcp-upgrade-listener')) {
          el.setAttribute('data-mcp-upgrade-listener', '1');
          el.addEventListener('ended', () => {
            if (el._mcpPendingFullSrc && el.getAttribute('data-mcp-bound-src') !== el._mcpPendingFullSrc) {
              const nextSrc = el._mcpPendingFullSrc;
              el._mcpPendingFullSrc = null;
              el.setAttribute('data-mcp-bound-src', nextSrc);
              el.setAttribute('data-mcp-video-quality', 'full');
              el.src = nextSrc;
              try { el.load(); } catch {}
            }
          }, { once: true });
        }
        return;
      }
      el.setAttribute('data-mcp-bound-src', targetSrc);
      if (isStreamTag) {
        el.setAttribute('data-mcp-video-quality', incomingPreview ? 'preview' : 'full');
      }
      if (!isStreamTag && currentAttrSrc === targetSrc) {
        el.style.visibility = '';
        el.style.display = '';
        el.setAttribute('data-mcp-hydrated', 'data-uri');
        return;
      }
      el.src = targetSrc;
      el.style.visibility = '';
      el.style.display = '';
      el.setAttribute('data-mcp-hydrated', 'data-uri');
      if (isStreamTag) {
        try { el.load(); } catch {}
      }
    };
    if (mediaEl) syncMediaElement(mediaEl);
    const targetWs = extractWsFromUrl(cleanUrl);
    const baseKeyNoWs = mKey ? stripKeyWs(mKey) : '';
    const cardCandidates = new Set([
      ...document.querySelectorAll('.mcp-inline-media-card[data-media-src="' + CSS.escape(cleanUrl) + '"]'),
      ...(mKey ? document.querySelectorAll('.mcp-inline-media-card[data-media-key="' + CSS.escape(mKey) + '"]') : []),
      ...(baseKeyNoWs && baseKeyNoWs !== mKey ? document.querySelectorAll('.mcp-inline-media-card[data-media-key="' + CSS.escape(baseKeyNoWs) + '"]') : [])
    ]);
    for (const card of cardCandidates) {
      if (card.classList.contains('mcp-studio-card')) continue;
      const cardKey = card.getAttribute('data-media-key') || '';
      const cardWs = extractWsFromUrl(cardKey) || extractWsFromUrl(card.getAttribute('data-media-src') || '');
      if (targetWs && cardWs && cardWs !== targetWs) continue;
      if (!cardWs && targetWs) {
        const ownerResp = card.closest(RESPONSE_SELECTOR);
        const ownerWs = ownerResp ? inferTurnWorkspace(ownerResp) : '';
        if (ownerWs && ownerWs !== targetWs) continue;
        if (mKey) card.setAttribute('data-media-key', mKey);
      }
      const innerMedia = card.querySelector('img, video, audio');
      if (innerMedia && innerMedia !== mediaEl) syncMediaElement(innerMedia);
      const qRank = resolvedMeta?.imageQualityRank || 1;
      card.setAttribute('data-mcp-quality', qRank >= 3 ? 'full' : (qRank === 2 ? 'hq' : 'preview'));
      if (resolvedMeta?.previewCompressed && !resolvedMeta?.fullStreamHydrated && !resolvedMeta?.fullImageHydrated) {
        card.setAttribute('data-mcp-preview-compressed', 'true');
        const capLabel = card.querySelector('.mcp-inline-media-caption > span');
        let badge = capLabel ? capLabel.querySelector('.mcp-preview-badge') : null;
        if (capLabel && !badge) {
          badge = document.createElement('span');
          badge.className = 'mcp-preview-badge';
          capLabel.appendChild(badge);
        }
        if (badge) {
          badge.classList.toggle('is-hd', qRank >= 2);
          badge.textContent = qRank >= 2
            ? '✨ 4K HQ Preview'
            : (resolvedMeta.originalSize > 0
              ? '⚡ 2K Preview (Orig: ' + formatMediaBytes(resolvedMeta.originalSize) + ')'
              : '⚡ 2K Preview');
        }
      } else if (resolvedMeta?.fullStreamHydrated || resolvedMeta?.fullImageHydrated || qRank >= 3) {
        card.removeAttribute('data-mcp-preview-compressed');
        const capLabel = card.querySelector('.mcp-inline-media-caption > span');
        let badge = capLabel ? capLabel.querySelector('.mcp-preview-badge') : null;
        if (badge) {
          badge.className = 'mcp-preview-badge is-hd';
          badge.textContent = '✨ Lossless Original';
        }
      }
      if (typeof card._mcpSyncQualityUi === 'function') {
        try { card._mcpSyncQualityUi(resolvedMeta); } catch {}
      }
      for (const a of card.querySelectorAll('a.mcp-open-full-link, a.mcp-download-link')) {
        const isDl = a.classList.contains('mcp-download-link');
        a.href = (!blobUrl && !isFixture && isDl && safeGuiHref.startsWith('http') && !safeGuiHref.includes('download='))
          ? (safeGuiHref + (safeGuiHref.includes('?') ? '&' : '?') + 'download=1')
          : navHref;
        delete a._mcpDataUri;
        if (!a.hasAttribute('data-mcp-fresh-blob-bound')) {
          a.setAttribute('data-mcp-fresh-blob-bound', '1');
          a.addEventListener('click', () => {
            const liveDataUri = getCachedDataUri(cleanUrl) || (mKey ? mediaDataUriCache.get(mKey) : null);
            if (!liveDataUri || !liveDataUri.startsWith('data:')) return;
            try {
              const cIdx = liveDataUri.indexOf(',');
              if (cIdx < 0) return;
              const hdr = liveDataUri.slice(5, cIdx);
              const mime = hdr.split(';')[0] || 'application/octet-stream';
              const bStr = atob(liveDataUri.slice(cIdx + 1));
              const u8 = new Uint8Array(bStr.length);
              for (let i = 0; i < bStr.length; i++) u8[i] = bStr.charCodeAt(i);
              const freshBlobUrl = URL.createObjectURL(new Blob([u8], { type: mime }));
              a.href = freshBlobUrl;
              setTimeout(() => { try { URL.revokeObjectURL(freshBlobUrl); } catch {} }, 120000);
            } catch {}
          });
        }
      }
    }
    const linkSelector = mKey
      ? 'a[data-mcp-media-key="' + CSS.escape(mKey) + '"], a[data-mcp-media-link="' + CSS.escape(cleanUrl) + '"]'
      : 'a[data-mcp-media-link="' + CSS.escape(cleanUrl) + '"]';
    for (const chatLink of document.querySelectorAll(linkSelector)) {
      chatLink.href = navHref;
      chatLink.target = '_blank';
      chatLink.rel = 'noopener noreferrer';
    }
  }

  const FAILED_MEDIA_TTL_MS = 5 * 60 * 1000;
  const failedMediaUrls = new Map();
  function isMediaFetchSuppressed(key) {
    if (!key) return false;
    const until = failedMediaUrls.get(key) || 0;
    if (until > Date.now()) return true;
    if (until > 0) failedMediaUrls.delete(key);
    return false;
  }
  function markMediaFetchNotFound(key) {
    if (!key) return;
    if (failedMediaUrls.size >= 512) failedMediaUrls.delete(failedMediaUrls.keys().next().value);
    failedMediaUrls.set(key, Date.now() + FAILED_MEDIA_TTL_MS);
  }

  function upgradeImgToDataUri(img, cleanUrl, preloadedDataUri = null) {
    if (!img || !cleanUrl) return;
    const isStreamEl = img.tagName === 'VIDEO' || img.tagName === 'AUDIO' || isStreamMediaUrl(cleanUrl);
    const wantsExplicitQuality = !isStreamEl && urlHasExplicitQuality(cleanUrl);
    const desiredImgRank = wantsExplicitQuality ? inferMediaQualityRank(cleanUrl, null) : 1;
    const mKey = canonicalMediaKey(cleanUrl);
    const failKey = mKey || cleanUrl;
    if (!preloadedDataUri && isMediaFetchSuppressed(failKey)) return;
    const knownMeta = mKey ? mediaMetaCache.get(mKey) : null;
    const cached = preloadedDataUri || getCachedDataUri(cleanUrl) || (!wantsExplicitQuality && mKey ? mediaDataUriCache.get(mKey) : null);
    if (cached && cached.startsWith('data:')) {
      applyHydratedDataUriToDom(img, cleanUrl, cached, knownMeta);
      const isAlreadyFullStream = !isStreamEl
        || Boolean(knownMeta?.fullStreamHydrated)
        || (!knownMeta?.previewCompressed && (cached.startsWith('data:video/mp4') || cached.startsWith('data:audio/')));
      const satisfiesImageQuality = isStreamEl || !wantsExplicitQuality || (knownMeta?.imageQualityRank || 0) >= desiredImgRank || Boolean(mediaDataUriCache.get(cleanUrl));
      if ((isAlreadyFullStream && satisfiesImageQuality) || (isFixture && !window.__MCP_ALLOW_FIXTURE_FETCH)) {
        return;
      }
    }
    if (isFixture && !window.__MCP_ALLOW_FIXTURE_FETCH) return;
    const fetchAttr = isStreamEl ? 'data-mcp-fetching-full' : (wantsExplicitQuality ? 'data-mcp-fetching-hq' : 'data-mcp-fetching');
    if (img.getAttribute(fetchAttr) === cleanUrl) return;
    img.setAttribute(fetchAttr, cleanUrl);
    const maxInlineBytes = isStreamEl ? (96 * 1024 * 1024) : (32 * 1024 * 1024);
    const clearFetchAttr = () => {
      img.removeAttribute(fetchAttr);
    };
    const runDirectCorsFetch = () => {
      const rawCandidates = [];
      const guiUrl = toGuiMediaUrl(cleanUrl);
      if (guiUrl) {
        rawCandidates.push(guiUrl);
      }
      const loopback = toLoopbackMediaUrl(cleanUrl);
      if (loopback) rawCandidates.push(loopback);
      rawCandidates.push(cleanUrl);
      if (guiUrl && !guiUrl.includes('node=peer')) {
        rawCandidates.push(guiUrl + '&node=peer');
      }
      const candidates = [];
      const wantsExplicitPreview = /[?&]preview=1(?:[&#]|$)/i.test(cleanUrl);
      for (const c of rawCandidates) {
        if (isStreamEl) {
          if (/^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(c) && !c.includes('full=')) {
            candidates.push(c + (c.includes('?') ? '&' : '?') + 'full=1');
          }
          if (!candidates.includes(c)) candidates.push(c);
        } else if (wantsExplicitQuality || wantsExplicitPreview) {
          if (!candidates.includes(c)) candidates.push(c);
        } else {
          if (/^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(c)) {
            candidates.push(c + (c.includes('?') ? '&' : '?') + 'full=1');
            candidates.push(c + (c.includes('?') ? '&' : '?') + 'hq=1');
          }
          if (!candidates.includes(c)) candidates.push(c);
        }
      }
      (async () => {
        try {
          for (const candidateUrl of candidates) {
            try {
              const res = await fetch(candidateUrl, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' });
              if (!res.ok) continue;
              const previewCompressed = res.headers.get('x-mcp-preview-compressed') === '1';
              const mediaQuality = (res.headers.get('x-mcp-media-quality') || (previewCompressed ? 'preview' : 'full')).trim();
              const originalSize = Number(res.headers.get('x-mcp-original-size') || 0);
              const width = Number(res.headers.get('x-mcp-image-width') || 0);
              const height = Number(res.headers.get('x-mcp-image-height') || 0);
              const originalWidth = Number(res.headers.get('x-mcp-original-width') || 0);
              const originalHeight = Number(res.headers.get('x-mcp-original-height') || 0);
              const blob = await res.blob();
              if (!blob || blob.size > maxInlineBytes) continue;
              const dataUri = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
              });
              if (dataUri && dataUri.startsWith('data:')) {
                applyHydratedDataUriToDom(img, cleanUrl, dataUri, { previewCompressed, mediaQuality, originalSize, width, height, originalWidth, originalHeight });
                return;
              }
            } catch {}
          }
        } finally {
          clearFetchAttr();
        }
      })();
    };
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try {
        const fetchTarget = (isStreamEl && !cleanUrl.includes('full='))
          ? (cleanUrl + (cleanUrl.includes('?') ? '&' : '?') + 'full=1')
          : cleanUrl;
        chrome.runtime.sendMessage({ type: 'MCP_FETCH_MEDIA_DATA_URI', url: fetchTarget }, resp => {
          if (!chrome.runtime?.lastError && resp?.ok && typeof resp.dataUri === 'string' && resp.dataUri.startsWith('data:')) {
            clearFetchAttr();
            applyHydratedDataUriToDom(img, cleanUrl, resp.dataUri, {
              previewCompressed: Boolean(resp.previewCompressed),
              mediaQuality: resp.mediaQuality || (resp.previewCompressed ? 'preview' : 'full'),
              originalSize: Number(resp.originalSize || 0),
              width: Number(resp.width || 0),
              height: Number(resp.height || 0),
              originalWidth: Number(resp.originalWidth || 0),
              originalHeight: Number(resp.originalHeight || 0)
            });
            return;
          }
          if (!chrome.runtime?.lastError && (resp?.notFound || /\b(?:403|404|410)\b/.test(String(resp?.error || '')))) {
            markMediaFetchNotFound(failKey);
            clearFetchAttr();
            return;
          }
          if (!chrome.runtime?.lastError && resp && resp.ok === false && /^HTTP\s+\d{3}\b/i.test(String(resp.error || ''))) {
            clearFetchAttr();
            return;
          }
          runDirectCorsFetch();
        });
        return;
      } catch {}
    }
    runDirectCorsFetch();
  }

  function attachTwoFingerZoomPanController({
    stageEl,
    getTargets,
    getAnnotating = () => false,
    allowSingleFingerPan = true,
    useLayoutZoom: optsUseLayoutZoom = true,
    onCancelSingleDrag = null,
    onZoomChange = null,
    onRequestHd = null
  }) {
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    let hdRequested = false;
    let singleDragging = false;
    let sx = 0, sy = 0;
    let touchActive = false;
    let tMx = 0, tMy = 0, tDist = 0, lastTap = 0;
    const ptrs = new Map();
    let pMx = 0, pMy = 0, pDist = 0;

    let baseLockedW = 0;
    let baseLockedH = 0;
    const useLayoutZoom = optsUseLayoutZoom !== false;

    const resolveTargets = () => {
      const list = typeof getTargets === 'function' ? getTargets() : (Array.isArray(getTargets) ? getTargets : []);
      return list.filter(Boolean);
    };

    const getBaseBox = () => {
      const vr = stageEl.getBoundingClientRect();
      const vw = vr.width || stageEl.offsetWidth || 480;
      const vh = vr.height || stageEl.offsetHeight || 360;
      const primary = resolveTargets()[0];
      if (useLayoutZoom && baseLockedW > 0 && baseLockedH > 0 && zoom > 1.001) {
        return { vw, vh, bw: baseLockedW, bh: baseLockedH };
      }
      const bw = (primary && primary.offsetWidth) || vw;
      const bh = (primary && primary.offsetHeight) || vh;
      return { vw, vh, bw, bh };
    };

    const clampPan = () => {
      if (zoom <= 1.001) {
        zoom = 1;
        panX = 0;
        panY = 0;
        return;
      }
      const { vw, vh, bw, bh } = getBaseBox();
      const maxX = Math.max((bw * (zoom - 1)) * 0.5, (bw * zoom - vw) * 0.5) + Math.min(vw, bw) * 0.12;
      const maxY = Math.max((bh * (zoom - 1)) * 0.5, (bh * zoom - vh) * 0.5) + Math.min(vh, bh) * 0.12;
      panX = Math.max(-maxX, Math.min(maxX, panX));
      panY = Math.max(-maxY, Math.min(maxY, panY));
    };

    const apply = () => {
      const primary = resolveTargets()[0];
      if (useLayoutZoom && zoom > 1.001 && baseLockedW <= 0 && primary) {
        const unzoomedW = primary.offsetWidth || stageEl.offsetWidth || 640;
        const unzoomedH = primary.offsetHeight || stageEl.offsetHeight || 420;
        if (unzoomedW > 16 && unzoomedH > 16) {
          baseLockedW = unzoomedW;
          baseLockedH = unzoomedH;
          stageEl.style.height = Math.round(stageEl.offsetHeight || unzoomedH) + 'px';
        }
      }
      clampPan();
      const zoomed = zoom > 1.001;
      if (useLayoutZoom && !zoomed) {
        baseLockedW = 0;
        baseLockedH = 0;
        stageEl.style.height = '';
      }
      stageEl.classList.toggle('is-zoomed', zoomed);
      stageEl.setAttribute('data-mcp-zoom', zoom.toFixed(3));
      stageEl.setAttribute('data-mcp-pan-x', panX.toFixed(1));
      stageEl.setAttribute('data-mcp-pan-y', panY.toFixed(1));
      if (useLayoutZoom && primary && primary.tagName === 'IMG' && resolveTargets().length === 1) {
        if (zoomed && baseLockedW > 0 && baseLockedH > 0) {
          primary.style.setProperty('max-width', 'none', 'important');
          primary.style.setProperty('max-height', 'none', 'important');
          primary.style.setProperty('width', `${(baseLockedW * zoom).toFixed(1)}px`, 'important');
          primary.style.setProperty('height', `${(baseLockedH * zoom).toFixed(1)}px`, 'important');
          primary.style.transform = `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px)`;
        } else {
          primary.style.removeProperty('max-width');
          primary.style.removeProperty('max-height');
          primary.style.removeProperty('width');
          primary.style.removeProperty('height');
          primary.style.transform = '';
        }
      } else {
        const tx = zoomed ? `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${zoom.toFixed(4)})` : '';
        for (const el of resolveTargets()) {
          el.style.transform = tx;
        }
      }
      if (zoom > 1.05 && !hdRequested && typeof onRequestHd === 'function') {
        hdRequested = true;
        try { onRequestHd(); } catch {}
      }
      if (typeof onZoomChange === 'function') {
        try { onZoomChange(zoom, panX, panY); } catch {}
      }
    };

    const setZoom = (nextZoom, focalClientX, focalClientY) => {
      const prev = zoom;
      const clamped = Math.max(1, Math.min(12, Number(nextZoom) || 1));
      if (clamped <= 1.001) {
        zoom = 1;
        panX = 0;
        panY = 0;
        apply();
        return;
      }
      if (typeof focalClientX === 'number' && typeof focalClientY === 'number') {
        const r = stageEl.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const ratio = clamped / Math.max(1, prev);
        panX = panX * ratio + (focalClientX - cx) * (1 - ratio);
        panY = panY * ratio + (focalClientY - cy) * (1 - ratio);
      } else if (prev > 1.001) {
        const ratio = clamped / prev;
        panX *= ratio;
        panY *= ratio;
      }
      zoom = clamped;
      apply();
    };

    const stepTwoFinger = (mx, my, dist, prevMx, prevMy, prevDist) => {
      const r = stageEl.getBoundingClientRect();
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const dmx = mx - prevMx;
      const dmy = my - prevMy;
      const rawScale = (prevDist > 8 && dist > 8) ? (dist / prevDist) : 1;
      const nextZ = Math.max(1, Math.min(8, zoom * rawScale));
      const ratio = nextZ / Math.max(1, zoom);
      panX = (panX + dmx) * ratio + (mx - cx) * (1 - ratio);
      panY = (panY + dmy) * ratio + (my - cy) * (1 - ratio);
      zoom = nextZ;
      apply();
    };

    stageEl.addEventListener('touchstart', (ev) => {
      if (getAnnotating()) return;
      if (ev.touches.length >= 2) {
        touchActive = true;
        singleDragging = false;
        if (onCancelSingleDrag) onCancelSingleDrag();
        ev.preventDefault();
        const t0 = ev.touches[0], t1 = ev.touches[1];
        tMx = (t0.clientX + t1.clientX) * 0.5;
        tMy = (t0.clientY + t1.clientY) * 0.5;
        tDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      } else if (ev.touches.length === 1 && allowSingleFingerPan) {
        touchActive = true;
        const t0 = ev.touches[0];
        const now = Date.now();
        if (now - lastTap < 280) {
          ev.preventDefault();
          setZoom(zoom > 1.2 ? 1 : 2.5, t0.clientX, t0.clientY);
          lastTap = 0;
          return;
        }
        lastTap = now;
        if (zoom > 1.001) {
          singleDragging = true;
          sx = t0.clientX - panX;
          sy = t0.clientY - panY;
        }
      }
    }, { passive: false });

    stageEl.addEventListener('touchmove', (ev) => {
      if (getAnnotating()) return;
      if (ev.touches.length >= 2) {
        ev.preventDefault();
        const t0 = ev.touches[0], t1 = ev.touches[1];
        const mx = (t0.clientX + t1.clientX) * 0.5;
        const my = (t0.clientY + t1.clientY) * 0.5;
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        stepTwoFinger(mx, my, dist, tMx, tMy, tDist);
        tMx = mx; tMy = my; tDist = dist;
      } else if (ev.touches.length === 1 && allowSingleFingerPan && singleDragging && zoom > 1.001) {
        ev.preventDefault();
        panX = ev.touches[0].clientX - sx;
        panY = ev.touches[0].clientY - sy;
        apply();
      }
    }, { passive: false });

    const onTouchEnd = (ev) => {
      if (ev.touches.length >= 2) {
        const t0 = ev.touches[0], t1 = ev.touches[1];
        tMx = (t0.clientX + t1.clientX) * 0.5;
        tMy = (t0.clientY + t1.clientY) * 0.5;
        tDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      } else if (ev.touches.length === 1) {
        tDist = 0;
        if (allowSingleFingerPan && zoom > 1.001) {
          singleDragging = true;
          sx = ev.touches[0].clientX - panX;
          sy = ev.touches[0].clientY - panY;
        }
      } else {
        singleDragging = false;
        tDist = 0;
        setTimeout(() => { touchActive = false; }, 60);
      }
    };
    stageEl.addEventListener('touchend', onTouchEnd);
    stageEl.addEventListener('touchcancel', onTouchEnd);

    stageEl.addEventListener('pointerdown', (ev) => {
      if (getAnnotating() || (touchActive && ev.pointerType === 'touch')) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size >= 2) {
        singleDragging = false;
        stageEl.classList.remove('is-dragging');
        stageEl.classList.add('is-panning');
        if (onCancelSingleDrag) onCancelSingleDrag();
        const arr = [...ptrs.values()];
        pMx = (arr[0].x + arr[1].x) * 0.5;
        pMy = (arr[0].y + arr[1].y) * 0.5;
        pDist = Math.hypot(arr[1].x - arr[0].x, arr[1].y - arr[0].y);
      } else if (allowSingleFingerPan && zoom > 1.001) {
        singleDragging = true;
        stageEl.classList.add('is-dragging');
        try { stageEl.setPointerCapture?.(ev.pointerId); } catch {}
        sx = ev.clientX - panX;
        sy = ev.clientY - panY;
      }
    });

    stageEl.addEventListener('pointermove', (ev) => {
      if (getAnnotating() || (touchActive && ev.pointerType === 'touch')) return;
      if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ptrs.size >= 2) {
        const arr = [...ptrs.values()];
        const mx = (arr[0].x + arr[1].x) * 0.5;
        const my = (arr[0].y + arr[1].y) * 0.5;
        const dist = Math.hypot(arr[1].x - arr[0].x, arr[1].y - arr[0].y);
        stepTwoFinger(mx, my, dist, pMx, pMy, pDist);
        pMx = mx; pMy = my; pDist = dist;
      } else if (allowSingleFingerPan && singleDragging && zoom > 1.001) {
        panX = ev.clientX - sx;
        panY = ev.clientY - sy;
        apply();
      }
    });

    const onPtrEnd = (ev) => {
      ptrs.delete(ev.pointerId);
      if (ptrs.size >= 2) {
        const arr = [...ptrs.values()];
        pMx = (arr[0].x + arr[1].x) * 0.5;
        pMy = (arr[0].y + arr[1].y) * 0.5;
        pDist = Math.hypot(arr[1].x - arr[0].x, arr[1].y - arr[0].y);
      } else if (ptrs.size === 1) {
        pDist = 0;
        stageEl.classList.remove('is-panning');
        const rem = [...ptrs.values()][0];
        if (allowSingleFingerPan && zoom > 1.001) {
          singleDragging = true;
          sx = rem.x - panX;
          sy = rem.y - panY;
        }
      } else {
        singleDragging = false;
        pDist = 0;
        stageEl.classList.remove('is-dragging', 'is-panning');
      }
    };
    stageEl.addEventListener('pointerup', onPtrEnd);
    stageEl.addEventListener('pointercancel', onPtrEnd);

    stageEl.addEventListener('wheel', (ev) => {
      if (getAnnotating()) return;
      const mult = ev.deltaMode === 1 ? 16 : (ev.deltaMode === 2 ? 100 : 1);
      const dx = ev.deltaX * mult;
      const dy = ev.deltaY * mult;
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        ev.stopPropagation();
        setZoom(zoom * Math.exp(-dy * 0.0045), ev.clientX, ev.clientY);
      } else if (zoom > 1.001) {
        ev.preventDefault();
        ev.stopPropagation();
        panX -= dx;
        panY -= dy;
        apply();
      }
    }, { passive: false });

    apply();
    const ctrl = {
      getState: () => ({ zoom, panX, panY, activePointers: ptrs.size }),
      setZoom,
      panBy: (dx, dy) => { panX += dx; panY += dy; apply(); },
      reset: () => { zoom = 1; panX = 0; panY = 0; apply(); }
    };
    stageEl._mcpZoomPan = ctrl;
    return ctrl;
  }

  const INLINE_RENDERABLE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|ico|mp4|webm|mov|ogv|mp3|wav|ogg|m4a|flac|aac|opus)(?:[?&#]|$)/i;
  const BLOCK_TAG_RE = /^(?:P|DIV|LI|UL|OL|BR|TR|TD|TH|H[1-6]|SECTION|ARTICLE|PRE|BLOCKQUOTE|HR|HEADER|FOOTER|MAIN|TABLE)$/i;

  function extractTextWithoutElements(rootEl, excludeSelector) {
    if (!rootEl) return '';
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (excludeSelector && node.matches?.(excludeSelector)) return;
      const isBlock = BLOCK_TAG_RE.test(node.tagName || '');
      if (isBlock) parts.push('\n');
      const shadowChildren = node.shadowRoot?.childNodes;
      if (shadowChildren && shadowChildren.length) {
        for (let i = 0; i < shadowChildren.length; i++) walk(shadowChildren[i]);
      }
      const children = node.childNodes;
      if (children && children.length) {
        for (let i = 0; i < children.length; i++) walk(children[i]);
      } else if (!shadowChildren?.length && typeof node.textContent === 'string') {
        parts.push(node.textContent);
      }
      if (isBlock) parts.push('\n');
    };
    walk(rootEl);
    return parts.join('');
  }

  function sanitizeLiveHttpMediaInDom(scope = document) {
    if (isFixture || location.protocol !== 'https:' || !scope?.querySelectorAll) return;
    for (const card of scope.querySelectorAll('.mcp-inline-media-card')) {
      if (card.classList.contains('mcp-studio-card')) continue;
      const mSrc = card.getAttribute('data-media-src') || '';
      if (/(\$\{|%24%7B|[<>\x60])/i.test(mSrc) || !INLINE_RENDERABLE_EXT_RE.test(mSrc)) {
        card.remove();
      }
    }
    for (const mediaEl of scope.querySelectorAll('img[src^="http://"], video[src^="http://"], audio[src^="http://"]')) {
      const raw = mediaEl.getAttribute('src') || '';
      mediaEl.removeAttribute('src');
      if (raw && !/(\$\{|%24%7B|[<>\x60])/i.test(raw) && raw.includes('/media/') && INLINE_RENDERABLE_EXT_RE.test(raw)) {
        mediaEl.setAttribute('data-media-raw-src', raw);
        upgradeImgToDataUri(mediaEl, raw);
      }
    }
  }
  sanitizeLiveHttpMediaInDom(document);

  function unwrapRedirectUrl(rawHref) {
    if (typeof rawHref !== 'string' || !rawHref) return '';
    try {
      if (rawHref.includes('google.com/url?')) {
        const u = new URL(rawHref, location.origin);
        return u.searchParams.get('q') || u.searchParams.get('url') || rawHref;
      }
    } catch {}
    return rawHref;
  }

  function extractMediaCandidatesFromResponse(responseEl, extraItems = []) {
    const map = new Map();
    const addCandidate = (rawUrl, customName = null, dataUri = null) => {
      if (typeof rawUrl !== 'string' || (!rawUrl.includes('/media/') && !rawUrl.includes('/api/media'))) return;
      if (/(\$\{|%24%7B|[<>\x60'"\\])/i.test(rawUrl)) return;
      if (/\/media\/(?:path|file|filename|example|placeholder|your_file|image_path|media_path)\./i.test(rawUrl)) return;
      const cleanUrl = normalizeMediaUrl(rawUrl);
      if (!cleanUrl || !INLINE_RENDERABLE_EXT_RE.test(cleanUrl)) return;
      const mKey = canonicalMediaKey(cleanUrl) || cleanUrl;
      if (dataUri && dataUri.startsWith('data:')) setCachedDataUri(cleanUrl, dataUri);
      const resolvedDataUri = dataUri || getCachedDataUri(cleanUrl) || null;
      if (!map.has(mKey)) {
        map.set(mKey, { key: mKey, url: cleanUrl, fileName: customName, dataUri: resolvedDataUri });
      } else {
        const existing = map.get(mKey);
        if (resolvedDataUri && !existing.dataUri) existing.dataUri = resolvedDataUri;
        if (cleanUrl.includes('sig=') && !existing.url.includes('sig=')) existing.url = cleanUrl;
        if (urlHasExplicitQuality(cleanUrl) && !urlHasExplicitQuality(existing.url)) {
          existing.url = cleanUrl;
        }
      }
    };

    if (responseEl) {
      if (Array.isArray(extraItems) && extraItems.length) {
        let boundMap = responseExtraMediaMap.get(responseEl);
        if (!boundMap) {
          boundMap = new Map();
          responseExtraMediaMap.set(responseEl, boundMap);
        }
        for (const item of extraItems) {
          if (item && typeof (item.localUrl || item.url) === 'string') {
            const cUrl = normalizeMediaUrl(isFixture ? (item.url || item.localUrl) : (item.localUrl || item.url));
            const mKey = canonicalMediaKey(cUrl) || cUrl;
            if (mKey) boundMap.set(mKey, item);
          }
        }
      }
      sanitizeLiveHttpMediaInDom(responseEl);
      const turnWs = inferTurnWorkspace(responseEl);
      const lookupScopedCache = (relPath, explicitWs = '') => {
        const cleanRel = (relPath || '').replaceAll('\\', '/').replace(/^\/+/, '');
        if (!cleanRel) return null;
        const targetWs = explicitWs || turnWs || '';
        if (targetWs) {
          const exact = mediaByPathCache.get(`${targetWs}:${cleanRel}`);
          if (exact) return exact;
          const fallback = mediaByPathCache.get(cleanRel);
          if (fallback && (!fallback.workspace || fallback.workspace === targetWs)) return fallback;
          return null;
        }
        const unqualified = mediaByPathCache.get(cleanRel);
        if (unqualified) {
          if (bridgeActiveWorkspace && unqualified.workspace && unqualified.workspace !== bridgeActiveWorkspace) return null;
          return unqualified;
        }
        return null;
      };
      for (const codeEl of [...responseEl.querySelectorAll('pre, code')]) {
        if (!codeEl.isConnected) continue;
        if (codeEl.closest('model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card, .tool-call-card, extension-processing, mat-expansion-panel, rich-textarea, .ql-editor')) continue;
        if (codeEl.tagName === 'CODE' && codeEl.parentElement?.tagName === 'PRE') continue;
        const rawCodeTxt = codeEl.textContent || '';
        if (!rawCodeTxt.includes('[LOCAL_MEDIA:')) continue;
        if (/[\$\{\}<>]|\.\.\./.test(rawCodeTxt) || !/\.(?:png|jpe?g|webp|gif|svg|bmp|ico|mp4|webm|mov|ogv|mp3|wav|ogg|m4a|flac|aac|opus|glb|obj)(?:[?&#|\]\s"'\x60]|$)/i.test(rawCodeTxt)) continue;
        const stripped = rawCodeTxt
          .replace(new RegExp(LOCAL_COMPARE_TOKEN_REGEX.source, 'gi'), '')
          .replace(new RegExp(LOCAL_MODEL_TOKEN_REGEX.source, 'gi'), '')
          .replace(new RegExp(LOCAL_THREEJS_TOKEN_REGEX.source, 'gi'), '')
          .replace(new RegExp(LOCAL_MEDIA_TOKEN_REGEX.source, 'gi'), '')
          .replace(/[\s\x60"']+/g, '');
        if (!stripped) {
          const holder = document.createElement(codeEl.tagName === 'PRE' ? 'div' : 'span');
          holder.textContent = rawCodeTxt;
          codeEl.replaceWith(holder);
        }
      }
      for (const mdImg of [...responseEl.querySelectorAll('img:not([data-mcp-hydrated])')]) {
        if (!mdImg.isConnected || mdImg.hasAttribute('data-mcp-icon-patched')) continue;
        if (mdImg.closest('.mcp-inline-media-gallery, .mcp-inline-media-card, model-thoughts, [data-test-id*="thought"], .thought-container')) continue;
        const rawImgSrc = (mdImg.getAttribute('data-media-raw-src') || mdImg.getAttribute('src') || '').trim();
        const rawImgAlt = (mdImg.getAttribute('alt') || '').trim();
        if (/^(?:data:|blob:|https?:\/\/(?:[^/]*\.)?(?:google\.com|googleusercontent\.com|gstatic\.com|ggpht\.com|ytimg\.com)\/)/i.test(rawImgSrc)) continue;
        if (rawImgSrc.includes('[LOCAL_MEDIA:') || rawImgAlt.includes('[LOCAL_MEDIA:')) {
          mdImg.replaceWith(document.createTextNode(rawImgSrc.includes('[LOCAL_MEDIA:') ? rawImgSrc : rawImgAlt));
          continue;
        }
        if (rawImgSrc && !rawImgSrc.includes('/media/') && !rawImgSrc.includes('/api/media') && !/^https?:\/\//i.test(rawImgSrc)) {
          const qIdx = rawImgSrc.indexOf('?');
          const rawOnly = qIdx >= 0 ? rawImgSrc.slice(0, qIdx) : rawImgSrc;
          const { relPath: normRel, inferredWs } = normalizeWorkspaceRelPath(rawOnly);
          if (normRel && INLINE_RENDERABLE_EXT_RE.test(normRel)) {
            const effWs = extractWsFromUrl(rawImgSrc) || inferredWs || turnWs || bridgeActiveWorkspace || '';
            const hit = lookupScopedCache(normRel, effWs);
            if (hit || chatUsesMcp() || turnWs || /^(?:sandbox:|file:|D:|C:)/i.test(rawImgSrc)) {
              const synthTag = '[LOCAL_MEDIA:image|' + normRel + (effWs ? '?ws=' + encodeURIComponent(effWs) : '') + ']';
              mdImg.replaceWith(document.createTextNode(synthTag));
            }
          }
        }
      }
      const text = extractTextWithoutElements(responseEl, 'pre, code, model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card');
      if (text.includes('LOCAL_MEDIA:') || text.includes('/media/') || text.includes('/api/media')) {
        LOCAL_MEDIA_TOKEN_REGEX.lastIndex = 0;
        let tm;
        while ((tm = LOCAL_MEDIA_TOKEN_REGEX.exec(text)) !== null) {
          const kindPrefixMatch = /^\[LOCAL_MEDIA:\s*(hq|hd|full|raw)\s*\|/i.exec(tm[0]);
          const forcedTokenKind = kindPrefixMatch ? kindPrefixMatch[1].toLowerCase() : '';
          const rawTokenPath = (tm[1] || '').trim();
          const qSplitIdx = rawTokenPath.indexOf('?');
          const { relPath, inferredWs } = normalizeWorkspaceRelPath(qSplitIdx >= 0 ? rawTokenPath.slice(0, qSplitIdx) : rawTokenPath);
          const tokenQueryWs = qSplitIdx >= 0 ? extractWsFromUrl(rawTokenPath) : '';
          if (!relPath || /[\$\{\}<>\x60]/.test(relPath) || !INLINE_RENDERABLE_EXT_RE.test(relPath)) continue;
          const tokenUrl = (tm[2] || '').trim();
          const effectiveWs = tokenQueryWs || inferredWs || extractWsFromUrl(tokenUrl) || turnWs || bridgeActiveWorkspace || '';
          const name = relPath.split(/[\\/]/).pop() || null;
          const byPath = lookupScopedCache(relPath, effectiveWs);
          const fallbackLocalUrl = 'http://127.0.0.1:8787/media/' + relPath.split('/').map(encodeURIComponent).join('/') + (effectiveWs ? '?ws=' + encodeURIComponent(effectiveWs) : '');
          const baseResolvedUrl = (tokenUrl && tokenUrl.includes('/media/'))
            ? tokenUrl
            : (byPath?.url || fallbackLocalUrl);
          const resolvedUrl = appendQualityParamsFromRaw(baseResolvedUrl, rawTokenPath, forcedTokenKind);
          const wantsHqToken = urlHasExplicitQuality(resolvedUrl);
          const candidateDataUri = (wantsHqToken && byPath?.previewCompressed && byPath?.mediaQuality !== 'full')
            ? (getCachedDataUri(resolvedUrl) || byPath?.dataUri || null)
            : (byPath?.dataUri || null);
          addCandidate(resolvedUrl, name, candidateDataUri);
        }
        const urlMatches = text.match(MEDIA_URL_REGEX) || [];
        for (const u of urlMatches) {
          const cleanU = normalizeMediaUrl(u);
          const uKey = canonicalMediaKey(cleanU);
          const uPath = stripKeyWs(uKey).replace(/^\/media\//, '');
          const uWs = extractWsFromUrl(cleanU) || turnWs || '';
          const byExact = lookupScopedCache(uPath, uWs);
          const urlName = decodeURIComponent((u.split('?')[0].split('/').pop() || '').trim());
          const dUri = getCachedDataUri(cleanU) || byExact?.dataUri || null;
          addCandidate((!cleanU.includes('sig=') && byExact?.url) ? byExact.url : u, urlName || null, dUri);
        }
      }
      for (const link of responseEl.querySelectorAll('a[href]')) {
        if (link.closest('.mcp-inline-media-gallery, model-thoughts, [data-test-id*="thought"], .thought-container')) continue;
        const rawHref = unwrapRedirectUrl(link.getAttribute('href') || link.href || '');
        const linkLabel = (link.textContent || '').trim();
        if (rawHref.includes('/studio-view')) {
          if (!link.hasAttribute('data-mcp-studio-pill')) {
            link.setAttribute('data-mcp-studio-pill', '1');
            link.setAttribute('target', '_blank');
            link.setAttribute('rel', 'noopener noreferrer');
            link.style.cssText = 'display:inline-flex;align-items:center;gap:6px;background:#ffffff;color:#000000;border:2px solid #000000;border-radius:999px;padding:5px 14px;font-weight:800;font-size:12.5px;text-decoration:none;margin:4px 0;line-height:1.3;';
          }
          continue;
        }
        if (rawHref.includes('/media/') || rawHref.includes('/api/media')) {
          const cleanHref = normalizeMediaUrl(rawHref);
          const hrefKey = canonicalMediaKey(cleanHref);
          const hrefPath = stripKeyWs(hrefKey).replace(/^\/media\//, '');
          const hrefWs = extractWsFromUrl(cleanHref) || turnWs || '';
          const byExact = lookupScopedCache(hrefPath, hrefWs);
          const filePart = decodeURIComponent((rawHref.split('?')[0].split('/').pop() || '').trim());
          const targetUrl = (!cleanHref.includes('sig=') && byExact?.url) ? byExact.url : rawHref;
          const normUrl = normalizeMediaUrl(targetUrl);
          const mKey = canonicalMediaKey(normUrl);
          link.setAttribute('data-mcp-media-link', normUrl);
          if (mKey) link.setAttribute('data-mcp-media-key', mKey);
          const dUri = getCachedDataUri(normUrl) || byExact?.dataUri || null;
          addCandidate(targetUrl, linkLabel || filePart || null, dUri);
          if (dUri) applyHydratedDataUriToDom(null, normUrl, dUri);
        } else if (mediaByPathCache.size > 0 && /^(?:sandbox:|file:)/i.test(rawHref)) {
          const strippedHref = rawHref.replace(/^sandbox:\/+|^file:\/+/i, '');
          const matchedEntry = lookupScopedCache(strippedHref, turnWs) || (linkLabel.includes('/') ? lookupScopedCache(linkLabel, turnWs) : null);
          if (matchedEntry?.url) {
            const normUrl = normalizeMediaUrl(matchedEntry.url);
            const mKey = canonicalMediaKey(normUrl);
            link.setAttribute('data-mcp-media-link', normUrl);
            if (mKey) link.setAttribute('data-mcp-media-key', mKey);
            addCandidate(matchedEntry.url, matchedEntry.fileName || linkLabel || null, matchedEntry.dataUri || null);
            const dUri = matchedEntry.dataUri || getCachedDataUri(normUrl);
            if (dUri) applyHydratedDataUriToDom(null, normUrl, dUri);
          }
        }
      }
      for (const nativeImg of responseEl.querySelectorAll('img[src*="/media/"], img[data-media-raw-src*="/media/"], video[src*="/media/"], video[data-media-raw-src*="/media/"]')) {
        if (nativeImg.closest('.mcp-inline-media-gallery, model-thoughts, [data-test-id*="thought"], .thought-container')) continue;
        const rawSrc = nativeImg.getAttribute('data-media-raw-src') || nativeImg.getAttribute('src') || nativeImg.src;
        if (!rawSrc || /(\$\{|%24%7B|[<>\x60])/i.test(rawSrc)) continue;
        const cleanRaw = rawSrc.replace(/[),.;\]>\x60'"]+$/, '');
        if (!isFixture && location.protocol === 'https:' && (nativeImg.getAttribute('src') || '').startsWith('http://')) {
          nativeImg.removeAttribute('src');
        }
        addCandidate(cleanRaw, nativeImg.getAttribute('alt') || null);
        upgradeImgToDataUri(nativeImg, normalizeMediaUrl(cleanRaw));
      }
    }

    const mergedExtra = [
      ...(Array.isArray(extraItems) ? extraItems : []),
      ...(responseEl && responseExtraMediaMap.has(responseEl) ? [...responseExtraMediaMap.get(responseEl).values()] : [])
    ];
    for (const item of mergedExtra) {
      const targetUrl = isFixture ? (item?.url || item?.localUrl) : (item?.localUrl || item?.url);
      if (item && typeof targetUrl === 'string') {
        addCandidate(targetUrl, item.fileName || item.path?.split(/[\\/]/).pop() || null, item.dataUri || null);
      }
    }
    return [...map.values()];
  }

  function mountCardInlineAtToken(responseEl, mKey, cleanUrl, card) {
    if (!responseEl || !card) return false;
    const baseKeyNoWs = stripKeyWs(mKey);
    const targetRel = baseKeyNoWs.replace(/^\/media\//, '');
    if (!targetRel) return false;
    try {
      const walker = document.createTreeWalker(responseEl, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const val = node.nodeValue || '';
          if (!val.includes('[LOCAL_MEDIA:')) return NodeFilter.FILTER_SKIP;
          const p = node.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          if (p.closest('pre, code, script, style, model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token, rich-textarea, .ql-editor')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      let textNode;
      while ((textNode = walker.nextNode()) !== null) {
        const val = textNode.nodeValue || '';
        LOCAL_MEDIA_TOKEN_REGEX.lastIndex = 0;
        let tm;
        while ((tm = LOCAL_MEDIA_TOKEN_REGEX.exec(val)) !== null) {
          const rawTokenPath = (tm[1] || '').trim();
          const qSplitIdx = rawTokenPath.indexOf('?');
          const { relPath, inferredWs } = normalizeWorkspaceRelPath(qSplitIdx >= 0 ? rawTokenPath.slice(0, qSplitIdx) : rawTokenPath);
          if (relPath !== targetRel) continue;
          const tokenQueryWs = (qSplitIdx >= 0 ? extractWsFromUrl(rawTokenPath) : '') || inferredWs;
          const targetWs = extractWsFromUrl(mKey) || extractWsFromUrl(cleanUrl);
          if (tokenQueryWs && targetWs && tokenQueryWs !== targetWs) continue;
          const matchStart = tm.index;
          const matchEnd = matchStart + tm[0].length;
          const beforeText = val.slice(0, matchStart);
          const matchedToken = val.slice(matchStart, matchEnd);
          const afterText = val.slice(matchEnd);
          const frag = document.createDocumentFragment();
          if (beforeText) frag.appendChild(document.createTextNode(beforeText));
          const hiddenToken = document.createElement('span');
          hiddenToken.className = 'mcp-local-media-token';
          hiddenToken.style.cssText = 'display:none !important;';
          hiddenToken.textContent = matchedToken;
          frag.appendChild(hiddenToken);
          frag.appendChild(card);
          if (afterText) frag.appendChild(document.createTextNode(afterText));
          textNode.replaceWith(frag);
          return true;
        }
      }
    } catch {}
    return false;
  }

  function fetchStudioDataUri(cleanUrl, onHydrated, isBinaryModel = false, onFail = null) {
    if (!cleanUrl || typeof onHydrated !== 'function') { if (onFail) onFail(); return; }
    if (cleanUrl.startsWith('data:')) {
      onHydrated(cleanUrl);
      return;
    }
    const cached = getCachedDataUri(cleanUrl);
    if (cached && cached.startsWith('data:')) {
      onHydrated(cached);
      return;
    }
    const maxBytes = isBinaryModel ? (96 * 1024 * 1024) : (32 * 1024 * 1024);
    const runFetchLoop = () => {
      const rawCandidates = [];
      if (isFixture && /^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(location.origin)) {
        try {
          const u = new URL(normalizeMediaUrl(cleanUrl), location.origin);
          const idx = u.pathname.indexOf('/media/');
          let rel = u.searchParams.get('path') || '';
          if (!rel && idx >= 0) {
            rel = decodeURIComponent(u.pathname.slice(idx + 7));
            const parts = rel.split('/');
            if (parts.length > 1 && /^[a-f0-9]{32,64}$/i.test(parts[0])) rel = parts.slice(1).join('/');
          }
          const ws = u.searchParams.get('ws') || '';
          if (rel) {
            const localOriginApi = location.origin + '/api/media?path=' + encodeURIComponent(rel) + (ws ? '&ws=' + encodeURIComponent(ws) : '');
            rawCandidates.push(localOriginApi);
            rawCandidates.push(localOriginApi + '&node=peer');
          }
        } catch {}
      }
      const guiUrl = toGuiMediaUrl(cleanUrl);
      if (guiUrl) rawCandidates.push(guiUrl);
      const loopback = toLoopbackMediaUrl(cleanUrl);
      if (loopback) rawCandidates.push(loopback);
      rawCandidates.push(cleanUrl);
      if (guiUrl && !guiUrl.includes('node=peer')) rawCandidates.push(guiUrl + '&node=peer');
      const candidates = [];
      for (const c of rawCandidates) {
        if (!c || candidates.includes(c)) continue;
        if (!isBinaryModel && /^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(c) && !c.includes('preview=')) {
          candidates.push(c + (c.includes('?') ? '&' : '?') + 'preview=1');
        }
        candidates.push(c);
      }
      (async () => {
        for (const candidateUrl of candidates) {
          try {
            const res = await fetch(candidateUrl, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' });
            if (!res.ok) continue;
            if (isBinaryModel) {
              const ab = await res.arrayBuffer();
              if (!ab || ab.byteLength === 0 || ab.byteLength > maxBytes) continue;
              onHydrated(ab);
              return;
            }
            const blob = await res.blob();
            if (!blob || blob.size === 0 || blob.size > maxBytes) continue;
            const dUri = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            if (dUri && dUri.startsWith('data:')) {
              setCachedDataUri(cleanUrl, dUri);
              onHydrated(dUri);
              return;
            }
          } catch {}
        }
        if (onFail) onFail();
      })();
    };
    if (isBinaryModel && !isFixture) {
      const fastGui = toGuiMediaUrl(cleanUrl);
      if (fastGui) {
        (async () => {
          try {
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
            const res = await fetch(fastGui, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', signal: ctrl?.signal });
            if (timer) clearTimeout(timer);
            if (res.ok) {
              const ab = await res.arrayBuffer();
              if (ab && ab.byteLength > 0 && ab.byteLength <= maxBytes) {
                onHydrated(ab);
                return;
              }
            }
          } catch {}
          if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
            const failKey = canonicalMediaKey(cleanUrl) || cleanUrl;
            if (isMediaFetchSuppressed(failKey)) { if (onFail) onFail(); return; }
            try {
              chrome.runtime.sendMessage({ type: 'MCP_FETCH_MEDIA_DATA_URI', url: cleanUrl }, resp => {
                if (!chrome.runtime?.lastError && resp?.ok && typeof resp.dataUri === 'string' && resp.dataUri.startsWith('data:')) {
                  setCachedDataUri(cleanUrl, resp.dataUri);
                  onHydrated(resp.dataUri);
                  return;
                }
                if (!chrome.runtime?.lastError && (resp?.notFound || /\b(?:403|404|410)\b/.test(String(resp?.error || '')))) {
                  markMediaFetchNotFound(failKey);
                  if (onFail) onFail();
                  return;
                }
                if (!chrome.runtime?.lastError && resp && resp.ok === false && /^HTTP\s+\d{3}\b/i.test(String(resp.error || ''))) {
                  if (onFail) onFail();
                  return;
                }
                runFetchLoop();
              });
              return;
            } catch {}
          }
          runFetchLoop();
        })();
        return;
      }
    }
    if (!isFixture && typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      const failKey = canonicalMediaKey(cleanUrl) || cleanUrl;
      if (isMediaFetchSuppressed(failKey)) {
        if (onFail) onFail();
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'MCP_FETCH_MEDIA_DATA_URI', url: cleanUrl }, resp => {
          if (!chrome.runtime?.lastError && resp?.ok && typeof resp.dataUri === 'string' && resp.dataUri.startsWith('data:')) {
            setCachedDataUri(cleanUrl, resp.dataUri);
            onHydrated(resp.dataUri);
            return;
          }
          if (!chrome.runtime?.lastError && (resp?.notFound || /\b(?:403|404|410)\b/.test(String(resp?.error || '')))) {
            markMediaFetchNotFound(failKey);
            if (onFail) onFail();
            return;
          }
          if (!chrome.runtime?.lastError && resp && resp.ok === false && /^HTTP\s+\d{3}\b/i.test(String(resp.error || ''))) {
            if (onFail) onFail();
            return;
          }
          runFetchLoop();
        });
        return;
      } catch {}
    }
    runFetchLoop();
  }

  function parseGlbGeometry(ab) {
    if (!ab || ab.byteLength < 20) throw Error('Invalid GLB buffer');
    const dv = new DataView(ab);
    if (dv.getUint32(0, true) !== 0x46546C67 || dv.getUint32(4, true) !== 2) {
      throw Error('Unsupported GLB header');
    }
    let offset = 12;
    let json = null;
    let binOffset = 0;
    let binLen = 0;
    while (offset + 8 <= ab.byteLength) {
      const chunkLen = dv.getUint32(offset, true);
      const chunkType = dv.getUint32(offset + 4, true);
      offset += 8;
      if (offset + chunkLen > ab.byteLength) break;
      if (chunkType === 0x4E4F534A) {
        json = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(ab, offset, chunkLen)));
      } else if (chunkType === 0x004E4942) {
        binOffset = offset;
        binLen = chunkLen;
      }
      offset += chunkLen;
    }
    if (!json || !Array.isArray(json.meshes) || !binLen) throw Error('GLB contains no binary mesh data');
    const accessors = json.accessors || [];
    const bufferViews = json.bufferViews || [];
    const typeComps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
    const compBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

    const readScalar = (bytePos, compType, normalized) => {
      switch (compType) {
        case 5126: return dv.getFloat32(bytePos, true);
        case 5125: return dv.getUint32(bytePos, true);
        case 5123: { const v = dv.getUint16(bytePos, true); return normalized ? v / 65535 : v; }
        case 5122: { const v = dv.getInt16(bytePos, true); return normalized ? Math.max(-1, v / 32767) : v; }
        case 5121: { const v = dv.getUint8(bytePos); return normalized ? v / 255 : v; }
        case 5120: { const v = dv.getInt8(bytePos); return normalized ? Math.max(-1, v / 127) : v; }
        default: return 0;
      }
    };

    const readAccessor = (accIdx) => {
      const acc = accessors[accIdx];
      if (!acc || acc.bufferView === undefined) return null;
      const bv = bufferViews[acc.bufferView];
      if (!bv) return null;
      const nComp = typeComps[acc.type] || 1;
      const cSize = compBytes[acc.componentType] || 4;
      const stride = bv.byteStride || (nComp * cSize);
      const start = binOffset + (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const count = acc.count || 0;
      const out = acc.type === 'SCALAR' && acc.componentType !== 5126
        ? new Uint32Array(count)
        : new Float32Array(count * nComp);
      for (let i = 0; i < count; i++) {
        const base = start + i * stride;
        for (let c = 0; c < nComp; c++) {
          out[i * nComp + c] = readScalar(base + c * cSize, acc.componentType, Boolean(acc.normalized));
        }
      }
      return { data: out, count, nComp };
    };

    const mul4 = (a, b) => {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          o[c * 4 + r] = a[0 * 4 + r] * b[c * 4 + 0] + a[1 * 4 + r] * b[c * 4 + 1] + a[2 * 4 + r] * b[c * 4 + 2] + a[3 * 4 + r] * b[c * 4 + 3];
        }
      }
      return o;
    };
    const nodeLocalMat = (node) => {
      if (Array.isArray(node?.matrix) && node.matrix.length === 16) return new Float32Array(node.matrix);
      const [tx = 0, ty = 0, tz = 0] = node?.translation || [];
      const [qx = 0, qy = 0, qz = 0, qw = 1] = node?.rotation || [];
      const [sx = 1, sy = 1, sz = 1] = node?.scale || [];
      const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
      const xx = qx * x2, xy = qx * y2, xz = qx * z2;
      const yy = qy * y2, yz = qy * z2, zz = qz * z2;
      const wx = qw * x2, wy = qw * y2, wz = qw * z2;
      return new Float32Array([
        (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
        (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
        (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
        tx, ty, tz, 1
      ]);
    };

    const posChunks = [], normChunks = [], colChunks = [], idxChunks = [];
    let totalVerts = 0;
    const materials = json.materials || [];

    const appendMesh = (meshIdx, worldMat) => {
      const mesh = json.meshes[meshIdx];
      if (!mesh || !Array.isArray(mesh.primitives)) return;
      for (const prim of mesh.primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        const posAcc = prim.attributes?.POSITION !== undefined ? readAccessor(prim.attributes.POSITION) : null;
        if (!posAcc || !posAcc.count) continue;
        const vCount = posAcc.count;
        const pOut = new Float32Array(vCount * 3);
        for (let i = 0; i < vCount; i++) {
          const x = posAcc.data[i * 3], y = posAcc.data[i * 3 + 1], z = posAcc.data[i * 3 + 2];
          pOut[i * 3] = worldMat[0] * x + worldMat[4] * y + worldMat[8] * z + worldMat[12];
          pOut[i * 3 + 1] = worldMat[1] * x + worldMat[5] * y + worldMat[9] * z + worldMat[13];
          pOut[i * 3 + 2] = worldMat[2] * x + worldMat[6] * y + worldMat[10] * z + worldMat[14];
        }
        let idxArr;
        if (prim.indices !== undefined) {
          const iAcc = readAccessor(prim.indices);
          idxArr = iAcc ? iAcc.data : null;
        }
        if (!idxArr) {
          idxArr = new Uint32Array(vCount);
          for (let i = 0; i < vCount; i++) idxArr[i] = i;
        }
        let nOut = new Float32Array(vCount * 3);
        const normAcc = prim.attributes?.NORMAL !== undefined ? readAccessor(prim.attributes.NORMAL) : null;
        if (normAcc && normAcc.count === vCount) {
          for (let i = 0; i < vCount; i++) {
            const nx = normAcc.data[i * 3], ny = normAcc.data[i * 3 + 1], nz = normAcc.data[i * 3 + 2];
            const rx = worldMat[0] * nx + worldMat[4] * ny + worldMat[8] * nz;
            const ry = worldMat[1] * nx + worldMat[5] * ny + worldMat[9] * nz;
            const rz = worldMat[2] * nx + worldMat[6] * ny + worldMat[10] * nz;
            const len = Math.hypot(rx, ry, rz) || 1;
            nOut[i * 3] = rx / len; nOut[i * 3 + 1] = ry / len; nOut[i * 3 + 2] = rz / len;
          }
        } else {
          for (let t = 0; t + 2 < idxArr.length; t += 3) {
            const i0 = idxArr[t] * 3, i1 = idxArr[t + 1] * 3, i2 = idxArr[t + 2] * 3;
            const ux = pOut[i1] - pOut[i0], uy = pOut[i1 + 1] - pOut[i0 + 1], uz = pOut[i1 + 2] - pOut[i0 + 2];
            const vx = pOut[i2] - pOut[i0], vy = pOut[i2 + 1] - pOut[i0 + 1], vz = pOut[i2 + 2] - pOut[i0 + 2];
            const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            nOut[i0] += cx; nOut[i0 + 1] += cy; nOut[i0 + 2] += cz;
            nOut[i1] += cx; nOut[i1 + 1] += cy; nOut[i1 + 2] += cz;
            nOut[i2] += cx; nOut[i2 + 1] += cy; nOut[i2 + 2] += cz;
          }
          for (let i = 0; i < vCount; i++) {
            const len = Math.hypot(nOut[i * 3], nOut[i * 3 + 1], nOut[i * 3 + 2]) || 1;
            nOut[i * 3] /= len; nOut[i * 3 + 1] /= len; nOut[i * 3 + 2] /= len;
          }
        }
        const cOut = new Float32Array(vCount * 3);
        const matFactor = materials[prim.material]?.pbrMetallicRoughness?.baseColorFactor || [0.76, 0.80, 0.86, 1];
        const colAcc = prim.attributes?.COLOR_0 !== undefined ? readAccessor(prim.attributes.COLOR_0) : null;
        for (let i = 0; i < vCount; i++) {
          const cr = colAcc ? colAcc.data[i * colAcc.nComp] : 1;
          const cg = colAcc ? colAcc.data[i * colAcc.nComp + 1] : 1;
          const cb = colAcc ? colAcc.data[i * colAcc.nComp + 2] : 1;
          cOut[i * 3] = cr * matFactor[0];
          cOut[i * 3 + 1] = cg * matFactor[1];
          cOut[i * 3 + 2] = cb * matFactor[2];
        }
        const shiftedIdx = new Uint32Array(idxArr.length);
        for (let i = 0; i < idxArr.length; i++) shiftedIdx[i] = idxArr[i] + totalVerts;
        posChunks.push(pOut);
        normChunks.push(nOut);
        colChunks.push(cOut);
        idxChunks.push(shiftedIdx);
        totalVerts += vCount;
      }
    };

    const ident = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const nodes = json.nodes || [];
    const visited = new Set();
    const walkNode = (nIdx, parentMat) => {
      if (visited.has(nIdx) || !nodes[nIdx]) return;
      visited.add(nIdx);
      const wMat = mul4(parentMat, nodeLocalMat(nodes[nIdx]));
      if (nodes[nIdx].mesh !== undefined) appendMesh(nodes[nIdx].mesh, wMat);
      for (const ch of nodes[nIdx].children || []) walkNode(ch, wMat);
    };
    const rootNodes = json.scenes?.[json.scene ?? 0]?.nodes;
    if (Array.isArray(rootNodes) && rootNodes.length) {
      for (const rn of rootNodes) walkNode(rn, ident);
    } else if (nodes.length) {
      for (let i = 0; i < nodes.length; i++) walkNode(i, ident);
    } else {
      for (let m = 0; m < json.meshes.length; m++) appendMesh(m, ident);
    }
    if (!totalVerts) throw Error('GLB yielded 0 vertices');

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 3);
    let vOff = 0;
    for (let k = 0; k < posChunks.length; k++) {
      positions.set(posChunks[k], vOff);
      normals.set(normChunks[k], vOff);
      colors.set(colChunks[k], vOff);
      vOff += posChunks[k].length;
    }
    const totalIndices = idxChunks.reduce((acc, a) => acc + a.length, 0);
    const indices = new Uint32Array(totalIndices);
    let iOff = 0;
    for (const ic of idxChunks) { indices.set(ic, iOff); iOff += ic.length; }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-5);
    const scale = 1.75 / span;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i] - cx) * scale;
      positions[i + 1] = (positions[i + 1] - cy) * scale;
      positions[i + 2] = (positions[i + 2] - cz) * scale;
    }
    const wireIndices = new Uint32Array((totalIndices / 3 | 0) * 6);
    let wOff = 0;
    for (let t = 0; t + 2 < totalIndices; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      wireIndices[wOff++] = a; wireIndices[wOff++] = b;
      wireIndices[wOff++] = b; wireIndices[wOff++] = c;
      wireIndices[wOff++] = c; wireIndices[wOff++] = a;
    }
    return { positions, normals, colors, indices, wireIndices, vertCount: totalVerts, triCount: (totalIndices / 3) | 0 };
  }

  function mountGlbTurntableViewer(card, canvas, hudEl, dataUri, fileName, state) {
    try {
      let ab;
      if (dataUri instanceof ArrayBuffer) {
        ab = dataUri;
      } else if (ArrayBuffer.isView(dataUri)) {
        ab = dataUri.buffer.slice(dataUri.byteOffset, dataUri.byteOffset + dataUri.byteLength);
      } else {
        const comma = dataUri.indexOf(',');
        const binStr = atob(comma >= 0 ? dataUri.slice(comma + 1) : dataUri);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        ab = bytes.buffer;
      }
      const geom = parseGlbGeometry(ab);
      card.setAttribute('data-mcp-hydrated', 'glb-ready');
      card.setAttribute('data-glb-verts', String(geom.vertCount));
      card.setAttribute('data-glb-tris', String(geom.triCount));
      hudEl.textContent = `${fileName} · ${geom.vertCount.toLocaleString()} verts · ${geom.triCount.toLocaleString()} tris`;

      if (!window.__mcpActiveWebGlEntries) window.__mcpActiveWebGlEntries = [];
      while (window.__mcpActiveWebGlEntries.length >= 4) {
        const victimIdx = window.__mcpActiveWebGlEntries.findIndex(e => !e?.canvas?.isConnected || !e?.state?.inViewport);
        const drop = window.__mcpActiveWebGlEntries.splice(victimIdx >= 0 ? victimIdx : 0, 1)[0];
        if (drop && typeof drop.dispose === 'function') {
          try { drop.dispose(); } catch {}
        } else if (drop?.gl) {
          try {
            if (drop.state) drop.state.demotedTo2d = true;
            if (typeof drop.gl.isContextLost !== 'function' || !drop.gl.isContextLost()) {
              drop.gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
          } catch {}
          drop.gl = null;
        }
      }
      let gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: true })
        || canvas.getContext('experimental-webgl', { antialias: true, alpha: false, preserveDrawingBuffer: true });
      if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) gl = null;

      let glRes = null;
      if (gl) {
        const vsSrc = `
          attribute vec3 aPos;
          attribute vec3 aNorm;
          attribute vec3 aCol;
          uniform float uYaw;
          uniform float uPitch;
          uniform float uDist;
          uniform float uAspect;
          varying vec3 vNorm;
          varying vec3 vCol;
          varying vec3 vViewPos;
          void main() {
            float cy = cos(uYaw), sy = sin(uYaw);
            float cx = cos(uPitch), sx = sin(uPitch);
            vec3 p1 = vec3(cy * aPos.x + sy * aPos.z, aPos.y, -sy * aPos.x + cy * aPos.z);
            vec3 p2 = vec3(p1.x, cx * p1.y - sx * p1.z, sx * p1.y + cx * p1.z);
            vec3 n1 = vec3(cy * aNorm.x + sy * aNorm.z, aNorm.y, -sy * aNorm.x + cy * aNorm.z);
            vNorm = normalize(vec3(n1.x, cx * n1.y - sx * n1.z, sx * n1.y + cx * n1.z));
            vCol = aCol;
            vec3 vp = vec3(p2.x, p2.y, p2.z - uDist);
            vViewPos = vp;
            float f = 2.82;
            float near = 0.05, far = 40.0;
            gl_Position = vec4((f / uAspect) * vp.x, f * vp.y, (vp.z * (far + near) + 2.0 * far * near) / (near - far), -vp.z);
          }
        `;
        const fsSrc = `
          precision mediump float;
          varying vec3 vNorm;
          varying vec3 vCol;
          varying vec3 vViewPos;
          uniform int uMode;
          void main() {
            if (uMode == 2) {
              gl_FragColor = vec4(0.62, 0.90, 1.0, 0.95);
              return;
            }
            vec3 N = normalize(vNorm);
            if (!gl_FrontFacing) N = -N;
            vec3 V = normalize(-vViewPos);
            vec3 L1 = normalize(vec3(0.58, 0.72, 0.65));
            vec3 L2 = normalize(vec3(-0.68, 0.22, 0.48));
            vec3 L3 = normalize(vec3(0.0, 0.45, -0.88));
            float d1 = max(dot(N, L1), 0.0);
            float d2 = max(dot(N, L2), 0.0);
            float rim = pow(1.0 - max(dot(N, V), 0.0), 2.6) * max(dot(N, L3) * 0.5 + 0.5, 0.0);
            vec3 H = normalize(L1 + V);
            float spec = pow(max(dot(N, H), 0.0), 32.0) * (uMode == 1 ? 0.16 : 0.22);
            vec3 base = uMode == 1 ? vec3(0.83, 0.77, 0.72) : (uMode == 3 ? vec3(0.11, 0.15, 0.24) : vCol);
            vec3 lit = base * (0.20 + 0.78 * d1 * vec3(1.0, 0.98, 0.95) + 0.28 * d2 * vec3(0.72, 0.84, 1.0))
                     + vec3(0.38, 0.54, 0.76) * rim * 0.35
                     + vec3(1.0) * spec;
            gl_FragColor = vec4(clamp(lit, 0.0, 1.0), 1.0);
          }
        `;
        const compile = (type, src) => {
          const s = gl.createShader(type);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
        };
        const vs = compile(gl.VERTEX_SHADER, vsSrc);
        const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
        if (vs && fs) {
          const prog = gl.createProgram();
          gl.attachShader(prog, vs);
          gl.attachShader(prog, fs);
          gl.linkProgram(prog);
          if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            const uintExt = geom.vertCount > 65535 ? gl.getExtension('OES_element_index_uint') : true;
            const mkBuf = (target, arr) => {
              const b = gl.createBuffer();
              gl.bindBuffer(target, b);
              gl.bufferData(target, arr, gl.STATIC_DRAW);
              return b;
            };
            const useUint32 = geom.vertCount > 65535 && Boolean(uintExt);
            const idxType = useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
            const triData = useUint32 ? geom.indices : new Uint16Array(geom.indices);
            const wireData = useUint32 ? geom.wireIndices : new Uint16Array(geom.wireIndices);
            glRes = {
              prog,
              posBuf: mkBuf(gl.ARRAY_BUFFER, geom.positions),
              normBuf: mkBuf(gl.ARRAY_BUFFER, geom.normals),
              colBuf: mkBuf(gl.ARRAY_BUFFER, geom.colors),
              triBuf: mkBuf(gl.ELEMENT_ARRAY_BUFFER, triData),
              wireBuf: mkBuf(gl.ELEMENT_ARRAY_BUFFER, wireData),
              idxType,
              triLen: triData.length,
              wireLen: wireData.length,
              aPos: gl.getAttribLocation(prog, 'aPos'),
              aNorm: gl.getAttribLocation(prog, 'aNorm'),
              aCol: gl.getAttribLocation(prog, 'aCol'),
              uYaw: gl.getUniformLocation(prog, 'uYaw'),
              uPitch: gl.getUniformLocation(prog, 'uPitch'),
              uDist: gl.getUniformLocation(prog, 'uDist'),
              uAspect: gl.getUniformLocation(prog, 'uAspect'),
              uMode: gl.getUniformLocation(prog, 'uMode')
            };
          }
        }
      }

      const drawFrame = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(320, Math.round((canvas.clientWidth || 680) * dpr));
        const h = Math.max(240, Math.round((canvas.clientHeight || 420) * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        const aspect = w / h;

        if (gl && glRes && !state.demotedTo2d && !state.contextLost) {
          gl.viewport(0, 0, w, h);
          gl.clearColor(0.03, 0.06, 0.12, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.enable(gl.DEPTH_TEST);
          gl.useProgram(glRes.prog);
          const bindAttr = (buf, loc) => {
            if (loc < 0) return;
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
          };
          bindAttr(glRes.posBuf, glRes.aPos);
          bindAttr(glRes.normBuf, glRes.aNorm);
          bindAttr(glRes.colBuf, glRes.aCol);
          gl.uniform1f(glRes.uYaw, state.yaw);
          gl.uniform1f(glRes.uPitch, state.pitch);
          gl.uniform1f(glRes.uDist, state.dist);
          gl.uniform1f(glRes.uAspect, aspect);
          if (state.shaderMode === 'wire') {
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(1.0, 1.0);
            gl.uniform1i(glRes.uMode, 3);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, glRes.triBuf);
            gl.drawElements(gl.TRIANGLES, glRes.triLen, glRes.idxType, 0);
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.uniform1i(glRes.uMode, 2);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, glRes.wireBuf);
            gl.drawElements(gl.LINES, glRes.wireLen, glRes.idxType, 0);
          } else {
            gl.uniform1i(glRes.uMode, state.shaderMode === 'clay' ? 1 : 0);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, glRes.triBuf);
            gl.drawElements(gl.TRIANGLES, glRes.triLen, glRes.idxType, 0);
          }
          return;
        }

        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) return;
        ctx2d.fillStyle = '#070d1a';
        ctx2d.fillRect(0, 0, w, h);
        const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
        const cx = Math.cos(state.pitch), sx = Math.sin(state.pitch);
        const f = 2.82;
        const step = Math.max(1, Math.ceil(geom.triCount / 4000)) * 3;
        const tris = [];
        for (let t = 0; t + 2 < geom.indices.length; t += step) {
          const idxs = [geom.indices[t], geom.indices[t + 1], geom.indices[t + 2]];
          const pts = [];
          let avgZ = 0, nxSum = 0, nySum = 0, nzSum = 0;
          let cr = 0, cg = 0, cb = 0;
          let clipped = false;
          for (const vi of idxs) {
            const px = geom.positions[vi * 3], py = geom.positions[vi * 3 + 1], pz = geom.positions[vi * 3 + 2];
            const p1x = cy * px + sy * pz, p1z = -sy * px + cy * pz;
            const p2y = cx * py - sx * p1z, p2z = sx * py + cx * p1z - state.dist;
            if (p2z >= -0.06) { clipped = true; break; }
            const invW = 1 / (-p2z);
            pts.push([(0.5 + 0.5 * (f / aspect) * p1x * invW) * w, (0.5 - 0.5 * f * p2y * invW) * h]);
            avgZ += p2z;
            const nx = geom.normals[vi * 3], ny = geom.normals[vi * 3 + 1], nz = geom.normals[vi * 3 + 2];
            const n1x = cy * nx + sy * nz, n1z = -sy * nx + cy * nz;
            nxSum += n1x; nySum += cx * ny - sx * n1z; nzSum += sx * ny + cx * n1z;
            cr += geom.colors[vi * 3]; cg += geom.colors[vi * 3 + 1]; cb += geom.colors[vi * 3 + 2];
          }
          if (!clipped) tris.push({ pts, z: avgZ / 3, nx: nxSum, ny: nySum, nz: nzSum, cr: cr / 3, cg: cg / 3, cb: cb / 3 });
        }
        tris.sort((a, b) => a.z - b.z);
        for (const tr of tris) {
          ctx2d.beginPath();
          ctx2d.moveTo(tr.pts[0][0], tr.pts[0][1]);
          ctx2d.lineTo(tr.pts[1][0], tr.pts[1][1]);
          ctx2d.lineTo(tr.pts[2][0], tr.pts[2][1]);
          ctx2d.closePath();
          if (state.shaderMode === 'wire') {
            ctx2d.strokeStyle = '#9dd2ff';
            ctx2d.lineWidth = 1;
            ctx2d.stroke();
          } else {
            const nLen = Math.hypot(tr.nx, tr.ny, tr.nz) || 1;
            const shade = 0.24 + 0.76 * Math.abs((tr.nx * 0.58 + tr.ny * 0.72 + tr.nz * 0.65) / nLen);
            const br = state.shaderMode === 'clay' ? 0.83 : tr.cr;
            const bg = state.shaderMode === 'clay' ? 0.77 : tr.cg;
            const bb = state.shaderMode === 'clay' ? 0.72 : tr.cb;
            ctx2d.fillStyle = `rgb(${Math.min(255, Math.round(br * shade * 255))},${Math.min(255, Math.round(bg * shade * 255))},${Math.min(255, Math.round(bb * shade * 255))})`;
            ctx2d.fill();
          }
        }
      };

      state.redraw = drawFrame;
      state.contextLost = false;
      state.inViewport = true;
      if (gl) window.__mcpActiveWebGlEntries.push({ canvas, gl, state });
      canvas.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); state.contextLost = true; });
      canvas.addEventListener('webglcontextrestored', () => { state.contextLost = false; drawFrame(); });
      drawFrame();
      let rafActive = false;
      let io = null;
      const cleanupViewer = () => {
        rafActive = false;
        visAbort.abort();
        try { io?.disconnect(); } catch {}
      };
      const tick = () => {
        if (!canvas.isConnected) { cleanupViewer(); return; }
        if (document.visibilityState === 'hidden' || !state.inViewport || (state.contextLost && !state.demotedTo2d)) { rafActive = false; return; }
        if (state.autoSpin && !state.dragging) {
          state.yaw += 0.008;
          drawFrame();
        }
        requestAnimationFrame(tick);
      };
      const maybeResumeTick = () => {
        if (document.visibilityState !== 'hidden' && state.inViewport && canvas.isConnected && !rafActive) {
          rafActive = true;
          drawFrame();
          requestAnimationFrame(tick);
        }
      };
      if (typeof IntersectionObserver === 'function') {
        io = new IntersectionObserver((entries) => {
          for (const ent of entries) {
            state.inViewport = Boolean(ent.isIntersecting);
          }
          if (state.inViewport) maybeResumeTick();
        }, { threshold: 0.05 });
        io.observe(canvas);
      }
      const visAbort = new AbortController();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') maybeResumeTick();
      }, { passive: true, signal: visAbort.signal });
      maybeResumeTick();
    } catch (err) {
      hudEl.textContent = `${fileName} · GLB parse error: ${err?.message || err}`;
    }
  }

  const vendorBundlePromises = new Map();
  function ensureVendorBundleLoaded(bundle) {
    if (bundle === 'three' && window.MCPThreeStudio?.mountThreeModelingStudio) return Promise.resolve(true);
    if (bundle === 'audacity' && window.MCPAudacityEditWidget?.mountAudacityAudioWorkbench) return Promise.resolve(true);
    if (vendorBundlePromises.has(bundle)) return vendorBundlePromises.get(bundle);
    const p = new Promise((resolve) => {
      if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
        try {
          chrome.runtime.sendMessage({ type: 'MCP_LOAD_VENDOR_BUNDLE', bundle }, (res) => {
            void chrome.runtime.lastError;
            resolve(Boolean(res?.ok));
          });
          return;
        } catch {}
      }
      resolve(false);
    }).finally(() => {
      if (bundle === 'three' && !window.MCPThreeStudio?.mountThreeModelingStudio) vendorBundlePromises.delete(bundle);
      if (bundle === 'audacity' && !window.MCPAudacityEditWidget?.mountAudacityAudioWorkbench) vendorBundlePromises.delete(bundle);
    });
    vendorBundlePromises.set(bundle, p);
    return p;
  }

  function hydrateStudioCardsInResponse(responseEl) {
    if (!responseEl || !(responseEl.textContent || '').includes('[LOCAL_MEDIA:')) return false;
    let mountedAny = false;
    const turnWs = inferTurnWorkspace(responseEl);
    const resolveStudioItem = (rawPart, explicitUrl = '') => {
      const trimmed = String(rawPart || '').trim();
      const qIdx = trimmed.indexOf('?');
      const { relPath, inferredWs } = normalizeWorkspaceRelPath(qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed);
      const effWs = (qIdx >= 0 ? extractWsFromUrl(trimmed) : '') || inferredWs || extractWsFromUrl(explicitUrl) || turnWs || bridgeActiveWorkspace || '';
      const exactHit = effWs ? (mediaByPathCache.get(`${effWs}:${relPath}`) || null) : null;
      const fallbackHit = mediaByPathCache.get(relPath);
      const hit = exactHit || (fallbackHit && (!effWs || !fallbackHit.workspace || fallbackHit.workspace === effWs) ? fallbackHit : null);
      const fallbackUrl = isFixture && /^http:\/\/(?:127\.0\.0\.1|localhost):/i.test(location.origin)
        ? `${location.origin}/api/media?path=${encodeURIComponent(relPath)}${effWs ? '&ws=' + encodeURIComponent(effWs) : ''}`
        : `${deriveGuiOrigin()}/api/media?path=${encodeURIComponent(relPath)}${effWs ? '&ws=' + encodeURIComponent(effWs) : ''}`;
      const baseCleanUrl = normalizeMediaUrl((explicitUrl && explicitUrl.includes('/media/')) ? explicitUrl : (hit?.url || fallbackUrl));
      const cleanUrl = appendQualityParamsFromRaw(baseCleanUrl, trimmed, '');
      return {
        relPath,
        ws: effWs,
        fileName: relPath.split(/[\\/]/).pop() || 'asset',
        url: cleanUrl,
        fullUrl: buildHighResMediaUrl(cleanUrl, 'full'),
        dataUri: (urlHasExplicitQuality(cleanUrl) && hit?.previewCompressed) ? (getCachedDataUri(cleanUrl) || null) : (hit?.dataUri || getCachedDataUri(cleanUrl) || null)
      };
    };

    const replaceTokenWithStudioCard = (regex, builderFn) => {
      const walker = document.createTreeWalker(responseEl, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const val = node.nodeValue || '';
          if (!val.includes('[LOCAL_MEDIA:')) return NodeFilter.FILTER_SKIP;
          const p = node.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          if (p.closest('pre, code, script, style, model-thoughts, [data-test-id*="thought"], .thought-container, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token, rich-textarea, .ql-editor')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      const textNodes = [];
      let n;
      while ((n = walker.nextNode()) !== null) textNodes.push(n);
      for (const textNode of textNodes) {
        if (!textNode.isConnected) continue;
        const val = textNode.nodeValue || '';
        regex.lastIndex = 0;
        const tm = regex.exec(val);
        if (!tm) continue;
        const built = builderFn(tm);
        if (!built) continue;
        const beforeText = val.slice(0, tm.index);
        const matchedToken = val.slice(tm.index, tm.index + tm[0].length);
        const afterText = val.slice(tm.index + tm[0].length);
        const frag = document.createDocumentFragment();
        if (beforeText) frag.appendChild(document.createTextNode(beforeText));
        const hiddenToken = document.createElement('span');
        hiddenToken.className = 'mcp-local-media-token';
        hiddenToken.style.cssText = 'display:none !important;';
        hiddenToken.textContent = matchedToken;
        frag.appendChild(hiddenToken);
        frag.appendChild(built);
        if (afterText) frag.appendChild(document.createTextNode(afterText));
        textNode.replaceWith(frag);
        mountedAny = true;
      }
    };

    replaceTokenWithStudioCard(LOCAL_COMPARE_TOKEN_REGEX, (tm) => {
      const rawA = (tm[1] || '').trim();
      const rawB = (tm[2] || '').trim();
      const tail = (tm[3] || '').trim();
      const sharedWs = extractWsFromUrl(rawB) || extractWsFromUrl(rawA) || extractWsFromUrl(tail) || turnWs || '';
      const itemA = resolveStudioItem(rawA.includes('ws=') || !sharedWs ? rawA : `${rawA}?ws=${encodeURIComponent(sharedWs)}`);
      const itemB = resolveStudioItem(rawB.includes('ws=') || !sharedWs ? rawB : `${rawB}?ws=${encodeURIComponent(sharedWs)}`, tail);
      if (!itemA.relPath || !itemB.relPath || /[\$\{\}<>\x60]/.test(itemA.relPath + itemB.relPath)) return null;
      const studioKey = `compare:${itemA.ws}:${itemA.relPath}|${itemB.ws}:${itemB.relPath}`;
      if (responseEl.querySelector(`.mcp-studio-compare-card[data-studio-key="${CSS.escape(studioKey)}"]`)) return null;

      const card = document.createElement('div');
      card.className = 'mcp-inline-media-card mcp-studio-card mcp-studio-compare-card';
      card.setAttribute('data-studio-key', studioKey);
      card.setAttribute('data-media-src', itemB.url);

      const header = document.createElement('div');
      header.className = 'mcp-studio-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `🔬 A/B Compare: ${itemA.fileName} vs ${itemB.fileName}`;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'mcp-studio-meta';
      metaSpan.textContent = 'Split 50% · Drag / ←→ / Dbl-Click';
      header.append(titleSpan, metaSpan);

      const stage = document.createElement('div');
      stage.className = 'mcp-compare-stage';
      stage.tabIndex = 0;
      stage.setAttribute('role', 'slider');
      stage.setAttribute('aria-label', 'Before and after image comparison slider');
      stage.setAttribute('aria-valuemin', '0');
      stage.setAttribute('aria-valuemax', '100');
      stage.setAttribute('aria-valuenow', '50');
      stage.setAttribute('data-mode', 'split');
      stage.style.setProperty('--mcp-split', '50%');
      stage.style.setProperty('--mcp-clip-right', '50%');

      const imgAfter = document.createElement('img');
      imgAfter.className = 'mcp-compare-after';
      imgAfter.alt = `After: ${itemB.fileName}`;
      imgAfter.decoding = 'async';
      imgAfter.draggable = false;

      const beforeClip = document.createElement('div');
      beforeClip.className = 'mcp-compare-before-clip';
      const imgBefore = document.createElement('img');
      imgBefore.className = 'mcp-compare-before';
      imgBefore.alt = `Before: ${itemA.fileName}`;
      imgBefore.decoding = 'async';
      imgBefore.draggable = false;
      beforeClip.appendChild(imgBefore);

      // Single GPU-composited handle wrapping divider + knob (zero layout reflow on drag)
      const handle = document.createElement('div');
      handle.className = 'mcp-compare-handle';
      const divider = document.createElement('div');
      divider.className = 'mcp-compare-divider';
      const knob = document.createElement('div');
      knob.className = 'mcp-compare-knob';
      knob.textContent = '⇔';
      handle.append(divider, knob);

      const pillBefore = document.createElement('span');
      pillBefore.className = 'mcp-compare-pill is-before';
      pillBefore.textContent = `BEFORE · ${itemA.fileName}`;
      const pillAfter = document.createElement('span');
      pillAfter.className = 'mcp-compare-pill is-after';
      pillAfter.textContent = `AFTER · ${itemB.fileName}`;

      // Zero upfront <canvas> allocation: diffCanvas & loupeCanvas are allocated lazily only on demand!
      let diffCanvas = null;
      let loupeCanvas = null;
      let loupeCtx = null;

      stage.append(imgAfter, beforeClip, handle, pillBefore, pillAfter);

      let splitPct = 50;
      let lastShownIntPct = 50;
      let preHoldPct = null;
      let dragging = false;
      let hoverScrub = false;
      let loupeActive = false;
      let diffComputed = false;

      // Cached stage geometry updated via ResizeObserver & pointerdown (0 getBoundingClientRect() inside pointermove!)
      let rectLeft = 0, rectTop = 0, rectW = 0, rectH = 0;
      const syncStageRect = () => {
        const r = stage.getBoundingClientRect();
        rectLeft = r.left;
        rectTop = r.top;
        rectW = r.width;
        rectH = r.height;
        if (rectW > 0) {
          stage.setAttribute('data-px-ready', '1');
          stage.style.setProperty('--mcp-split-px', `${((splitPct * 0.01) * rectW).toFixed(1)}px`);
        }
      };
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
          const r = stage.getBoundingClientRect();
          rectLeft = r.left; rectTop = r.top; rectW = r.width; rectH = r.height;
          if (rectW > 0) {
            stage.setAttribute('data-px-ready', '1');
            stage.style.setProperty('--mcp-split-px', `${((splitPct * 0.01) * rectW).toFixed(1)}px`);
          }
        });
        ro.observe(stage);
      }

      const applySplitPct = (nextPct) => {
        splitPct = Math.max(0, Math.min(100, nextPct));
        const pctStr = `${splitPct.toFixed(2)}%`;
        const rightClip = `${(100 - splitPct).toFixed(2)}%`;
        stage.style.setProperty('--mcp-split', pctStr);
        stage.style.setProperty('--mcp-clip-right', rightClip);
        if (rectW > 0) {
          stage.setAttribute('data-px-ready', '1');
          stage.style.setProperty('--mcp-split-px', `${((splitPct * 0.01) * rectW).toFixed(1)}px`);
        }
        const rounded = Math.round(splitPct);
        if (rounded !== lastShownIntPct && stage.getAttribute('data-mode') === 'split') {
          lastShownIntPct = rounded;
          metaSpan.textContent = `Split ${rounded}%`;
          stage.setAttribute('aria-valuenow', String(rounded));
        }
      };

      const ensureLoupeCanvas = () => {
        if (!loupeCanvas) {
          loupeCanvas = document.createElement('canvas');
          loupeCanvas.className = 'mcp-compare-loupe';
          loupeCanvas.width = 160;
          loupeCanvas.height = 160;
          loupeCtx = loupeCanvas.getContext('2d', { alpha: false });
          stage.appendChild(loupeCanvas);
        }
        return loupeCtx;
      };

      const renderLoupeAt = (clientX, clientY) => {
        if (!loupeActive || !imgBefore.naturalWidth || !imgAfter.naturalWidth) {
          if (loupeCanvas) loupeCanvas.style.display = 'none';
          return;
        }
        if (!rectW || !rectH) syncStageRect();
        if (!rectW || !rectH) return;
        const lctx = ensureLoupeCanvas();
        if (!lctx) return;

        // Account for object-fit: contain letterboxing so 4x pixel sampling is 100% coordinate-accurate
        const natRatio = imgAfter.naturalWidth / Math.max(1, imgAfter.naturalHeight);
        const boxRatio = rectW / Math.max(1, rectH);
        let drawW = rectW, drawH = rectH, offX = 0, offY = 0;
        if (natRatio > boxRatio) {
          drawH = rectW / natRatio;
          offY = (rectH - drawH) * 0.5;
        } else {
          drawW = rectH * natRatio;
          offX = (rectW - drawW) * 0.5;
        }
        const relX = clientX - rectLeft;
        const relY = clientY - rectTop;
        const u = Math.max(0, Math.min(1, (relX - offX) / Math.max(1, drawW)));
        const v = Math.max(0, Math.min(1, (relY - offY) / Math.max(1, drawH)));

        const lx = (relX + 176 > rectW) ? Math.max(6, relX - 172) : Math.max(6, relX + 14);
        const ly = Math.max(6, Math.min(rectH - 166, relY - 80));
        loupeCanvas.style.transform = `translate3d(${lx.toFixed(0)}px, ${ly.toFixed(0)}px, 0)`;
        loupeCanvas.style.display = 'block';

        lctx.imageSmoothingEnabled = false;
        lctx.fillStyle = '#000000';
        lctx.fillRect(0, 0, 160, 160);
        const srcW = 20, srcH = 40;
        lctx.drawImage(imgBefore, Math.max(0, u * imgBefore.naturalWidth - 10), Math.max(0, v * imgBefore.naturalHeight - 20), srcW, srcH, 0, 0, 80, 160);
        lctx.drawImage(imgAfter, Math.max(0, u * imgAfter.naturalWidth - 10), Math.max(0, v * imgAfter.naturalHeight - 20), srcW, srcH, 80, 0, 80, 160);
        lctx.fillStyle = '#ffffff';
        lctx.fillRect(79, 0, 2, 160);
      };

      // Ultra-fast 512px integer Uint32Array diff heatmap (<4ms main-thread execution + immediate scratch release)
      const computeDiffHeatmap = () => {
        if (!imgBefore.naturalWidth || !imgAfter.naturalWidth) return;
        if (!diffCanvas) {
          diffCanvas = document.createElement('canvas');
          diffCanvas.className = 'mcp-compare-diff-canvas';
          stage.insertBefore(diffCanvas, handle);
        }
        const maxEdge = 384;
        const baseW = Math.max(imgBefore.naturalWidth, imgAfter.naturalWidth);
        const baseH = Math.max(imgBefore.naturalHeight, imgAfter.naturalHeight);
        const scale = Math.min(1, maxEdge / Math.max(1, Math.max(baseW, baseH)));
        const w = Math.max(1, Math.round(baseW * scale));
        const h = Math.max(1, Math.round(baseH * scale));
        diffCanvas.width = w;
        diffCanvas.height = h;
        const off = document.createElement('canvas'); off.width = w; off.height = h;
        const cs = off.getContext('2d', { willReadFrequently: true });
        const cd = diffCanvas.getContext('2d');
        if (!cs || !cd) return;
        cs.drawImage(imgBefore, 0, 0, w, h);
        const da = cs.getImageData(0, 0, w, h).data;
        cs.clearRect(0, 0, w, h);
        cs.drawImage(imgAfter, 0, 0, w, h);
        const db = cs.getImageData(0, 0, w, h).data;
        off.width = 0; off.height = 0;

        const outImg = cd.createImageData(w, h);
        const out32 = new Uint32Array(outImg.data.buffer);
        let changed = 0, maeSum3 = 0;
        const pxCount = w * h;
        for (let p = 0, i = 0; p < pxCount; p++, i += 4) {
          const dr = da[i] > db[i] ? da[i] - db[i] : db[i] - da[i];
          const dg = da[i + 1] > db[i + 1] ? da[i + 1] - db[i + 1] : db[i + 1] - da[i + 1];
          const dbv = da[i + 2] > db[i + 2] ? da[i + 2] - db[i + 2] : db[i + 2] - da[i + 2];
          const sum3 = dr + dg + dbv;
          maeSum3 += sum3;
          if (sum3 > 12) changed++;
          const d = (sum3 * 85) >> 8;
          const amp = d > 63 ? 255 : (d << 2);
          const lum = ((db[i] + db[i + 1] + db[i + 2]) * 20) >> 8;
          const rOut = lum + amp > 255 ? 255 : lum + amp;
          const gAdd = amp > 90 ? (((amp - 90) * 333) >> 8) : 0;
          const gOut = lum + gAdd > 255 ? 255 : lum + gAdd;
          const bOut = lum + (amp > 12 ? 40 : 0) > 255 ? 255 : lum + (amp > 12 ? 40 : 0);
          out32[p] = (255 << 24) | (bOut << 16) | (gOut << 8) | rOut;
        }
        cd.putImageData(outImg, 0, 0);
        diffComputed = true;
        const pct = ((changed / Math.max(1, pxCount)) * 100).toFixed(1);
        const mae = (maeSum3 / (3 * Math.max(1, pxCount))).toFixed(2);
        metaSpan.textContent = `Δ ${pct}% px · MAE ${mae}`;
        card.setAttribute('data-diff-changed-pct', pct);
      };

      // Coalesced single-rAF pointer loop (zero main-thread jank even on 1000Hz polling mice!)
      let rafPending = false;
      let latestX = 0, latestY = 0;
      let wantSplitUpdate = false, wantLoupeUpdate = false;
      const flushPointerFrame = () => {
        rafPending = false;
        if (wantSplitUpdate && stage.getAttribute('data-mode') === 'split' && rectW > 0) {
          applySplitPct(((latestX - rectLeft) / rectW) * 100);
        }
        if (wantLoupeUpdate && loupeActive) {
          renderLoupeAt(latestX, latestY);
        }
        wantSplitUpdate = false;
        wantLoupeUpdate = false;
      };
      const schedulePointerFrame = () => {
        if (!rafPending) {
          rafPending = true;
          requestAnimationFrame(flushPointerFrame);
        }
      };

      let compareHdLoaded = false;
      const upgradeCompareToHd = () => {
        if (compareHdLoaded) return;
        compareHdLoaded = true;
        const freshA = resolveStudioItem(rawA.includes('ws=') || !sharedWs ? rawA : `${rawA}?ws=${encodeURIComponent(sharedWs)}`);
        const freshB = resolveStudioItem(rawB.includes('ws=') || !sharedWs ? rawB : `${rawB}?ws=${encodeURIComponent(sharedWs)}`, tail);
        const fullUrlA = freshA.fullUrl || buildHighResMediaUrl(freshA.url, 'full');
        const fullUrlB = freshB.fullUrl || buildHighResMediaUrl(freshB.url, 'full');
        if (fullUrlA) {
          fetchStudioDataUri(fullUrlA, (dUri) => {
            assignLightweightImgSrc(imgBefore, dUri, `cmpA_hd:${studioKey}`);
            diffComputed = false;
          }, false, () => {});
        }
        if (fullUrlB) {
          fetchStudioDataUri(fullUrlB, (dUri) => {
            assignLightweightImgSrc(imgAfter, dUri, `cmpB_hd:${studioKey}`);
            diffComputed = false;
            if (btnCmpHd) {
              btnCmpHd.classList.add('is-active');
              btnCmpHd.setAttribute('aria-pressed', 'true');
              btnCmpHd.textContent = '✨ HD Ready';
            }
          }, false, () => {});
        }
      };

      let btnCmpZ1, btnCmpZ2, btnCmpZ4, btnCmpHd;
      const cmpZoomCtrl = attachTwoFingerZoomPanController({
        stageEl: stage,
        getTargets: () => [imgAfter, imgBefore, diffCanvas],
        getAnnotating: () => Boolean(stage.querySelector('.mcp-annot-overlay.is-selecting')),
        allowSingleFingerPan: false,
        useLayoutZoom: false,
        onCancelSingleDrag: () => {
          if (dragging) {
            dragging = false;
            stage.classList.remove('is-dragging');
          }
        },
        onRequestHd: upgradeCompareToHd,
        onZoomChange: (z) => {
          for (const [b, zv] of [[btnCmpZ1, 1], [btnCmpZ2, 2], [btnCmpZ4, 4]]) {
            if (!b) continue;
            const on = Math.abs(z - zv) < 0.08;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          }
        }
      });

      stage.addEventListener('pointerenter', syncStageRect, { passive: true });
      stage.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        if (cmpZoomCtrl.getState().activePointers >= 2) return;
        syncStageRect();
        stage.focus({ preventScroll: true });
        if (stage.getAttribute('data-mode') === 'split' && rectW > 0) {
          dragging = true;
          stage.classList.add('is-dragging');
          try { stage.setPointerCapture(ev.pointerId); } catch {}
          applySplitPct(((ev.clientX - rectLeft) / rectW) * 100);
        }
      });
      stage.addEventListener('pointermove', (ev) => {
        if (cmpZoomCtrl.getState().activePointers >= 2) return;
        const shouldScrub = dragging || (hoverScrub && stage.getAttribute('data-mode') === 'split');
        if (!shouldScrub && !loupeActive) return;
        latestX = ev.clientX;
        latestY = ev.clientY;
        if (shouldScrub) wantSplitUpdate = true;
        if (loupeActive) wantLoupeUpdate = true;
        schedulePointerFrame();
      }, { passive: true });
      const endDrag = () => {
        if (dragging) {
          dragging = false;
          stage.classList.remove('is-dragging');
        }
      };
      stage.addEventListener('pointerup', endDrag, { passive: true });
      stage.addEventListener('pointercancel', endDrag, { passive: true });
      stage.addEventListener('pointerleave', () => {
        endDrag();
        if (loupeCanvas) loupeCanvas.style.display = 'none';
      }, { passive: true });
      stage.addEventListener('dblclick', () => {
        if (stage.getAttribute('data-mode') === 'split') {
          syncStageRect();
          applySplitPct(50);
        }
      });
      stage.addEventListener('keydown', (ev) => {
        if (stage.getAttribute('data-mode') !== 'split') return;
        const step = ev.shiftKey ? 5 : 1;
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); syncStageRect(); applySplitPct(splitPct - step); }
        else if (ev.key === 'ArrowRight') { ev.preventDefault(); syncStageRect(); applySplitPct(splitPct + step); }
        else if (ev.key === 'Home') { ev.preventDefault(); syncStageRect(); applySplitPct(0); }
        else if (ev.key === 'End') { ev.preventDefault(); syncStageRect(); applySplitPct(100); }
        else if (ev.key === ' ' && preHoldPct === null) { ev.preventDefault(); syncStageRect(); preHoldPct = splitPct; applySplitPct(splitPct >= 50 ? 0 : 100); }
      });
      stage.addEventListener('keyup', (ev) => {
        if (ev.key === ' ' && preHoldPct !== null) {
          ev.preventDefault();
          const restore = preHoldPct;
          preHoldPct = null;
          applySplitPct(restore);
        }
      });

      const toolbar = document.createElement('div');
      toolbar.className = 'mcp-studio-toolbar';
      const mkBtn = (label, active, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mcp-studio-btn' + (active ? ' is-active' : '');
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };
      let btnSplit, btnSide, btnDiff, btnLoupe, btnHover;
      const setMode = (mode) => {
        stage.setAttribute('data-mode', mode);
        for (const [b, m] of [[btnSplit, 'split'], [btnSide, 'side'], [btnDiff, 'diff']]) {
          const on = m === mode;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        if (mode === 'diff') {
          if (!diffComputed) computeDiffHeatmap();
        } else if (mode === 'side') {
          metaSpan.textContent = 'Side-by-Side';
        } else {
          syncStageRect();
          metaSpan.textContent = `Split ${Math.round(splitPct)}%`;
        }
      };
      btnSplit = mkBtn('⇔ Split Wipe', true, () => setMode('split'));
      btnSide = mkBtn('◫ Side-by-Side', false, () => setMode('side'));
      btnDiff = mkBtn('Δ Pixel Diff', false, () => setMode('diff'));
      btnLoupe = mkBtn('🔍 4x Loupe', false, () => {
        loupeActive = !loupeActive;
        btnLoupe.classList.toggle('is-active', loupeActive);
        btnLoupe.setAttribute('aria-pressed', loupeActive ? 'true' : 'false');
        if (!loupeActive && loupeCanvas) loupeCanvas.style.display = 'none';
      });
      btnHover = mkBtn('⚡ Hover Scrub', false, () => {
        hoverScrub = !hoverScrub;
        btnHover.classList.toggle('is-active', hoverScrub);
        btnHover.setAttribute('aria-pressed', hoverScrub ? 'true' : 'false');
      });
      btnCmpZ1 = mkBtn('1x', true, () => cmpZoomCtrl.setZoom(1));
      btnCmpZ2 = mkBtn('2x', false, () => cmpZoomCtrl.setZoom(2));
      btnCmpZ4 = mkBtn('4x', false, () => cmpZoomCtrl.setZoom(4));
      btnCmpHd = mkBtn('✨ HD', false, () => upgradeCompareToHd());
      toolbar.append(btnSplit, btnSide, btnDiff, btnLoupe, btnHover, btnCmpZ1, btnCmpZ2, btnCmpZ4, btnCmpHd);

      const assignLightweightImgSrc = (imgEl, dUri, cacheHint) => {
        const useBlob = !isFixture && location.protocol === 'https:';
        const fastSrc = useBlob ? (dataUriToBlobUrl(dUri, cacheHint) || dUri) : dUri;
        imgEl.src = fastSrc;
        imgEl.setAttribute('data-mcp-hydrated', 'data-uri');
        try { imgEl.decode?.().catch(() => {}); } catch {}
      };

      const checkReady = () => {
        if (imgBefore.getAttribute('data-mcp-hydrated') && imgAfter.getAttribute('data-mcp-hydrated')) {
          syncStageRect();
          card.setAttribute('data-mcp-hydrated', 'compare-ready');
        }
      };
      let loadingA = false, loadingB = false;
      card._mcpTryHydrate = () => {
        const freshA = resolveStudioItem(rawA.includes('ws=') || !sharedWs ? rawA : `${rawA}?ws=${encodeURIComponent(sharedWs)}`);
        const freshB = resolveStudioItem(rawB.includes('ws=') || !sharedWs ? rawB : `${rawB}?ws=${encodeURIComponent(sharedWs)}`, tail);
        if (!imgBefore.getAttribute('data-mcp-hydrated') && (!loadingA || freshA.dataUri)) {
          loadingA = true;
          fetchStudioDataUri(freshA.dataUri || freshA.url, (dUri) => {
            loadingA = false;
            assignLightweightImgSrc(imgBefore, dUri, `cmpA:${studioKey}`);
            diffComputed = false;
            checkReady();
          }, false, () => { loadingA = false; });
        }
        if (!imgAfter.getAttribute('data-mcp-hydrated') && (!loadingB || freshB.dataUri)) {
          loadingB = true;
          fetchStudioDataUri(freshB.dataUri || freshB.url, (dUri) => {
            loadingB = false;
            assignLightweightImgSrc(imgAfter, dUri, `cmpB:${studioKey}`);
            diffComputed = false;
            checkReady();
          }, false, () => { loadingB = false; });
        }
      };
      card._mcpOnCollapseChange = (isCollapsed) => {
        if (!isCollapsed) {
          requestAnimationFrame(() => syncStageRect());
        }
      };
      card._mcpTryHydrate();

      card.append(header, stage, toolbar);
      attachCollapsibleHeaderToCard(card, { prefKey: studioKey, studioHeader: header });
      attachInteractiveAnnotatorToCard(card, {
        mediaKind: 'compare',
        stageEl: stage,
        fileName: `${itemA.fileName}_vs_${itemB.fileName}.png`,
        sourcePath: itemB.relPath || itemA.relPath,
        workspace: itemB.ws || itemA.ws || '',
        peerNode: Boolean(itemB.url?.includes('node=peer') || itemA.url?.includes('node=peer')),
        captureSnapshot: async () => {
          const nw = imgAfter.naturalWidth || imgBefore.naturalWidth || 1024;
          const nh = imgAfter.naturalHeight || imgBefore.naturalHeight || 768;
          const cw = Math.min(1600, nw);
          const ch = Math.max(1, Math.round(nh * (cw / Math.max(1, nw))));
          const cv = document.createElement('canvas');
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext('2d');
          if (imgAfter.naturalWidth > 0) ctx.drawImage(imgAfter, 0, 0, cw, ch);
          if (imgBefore.naturalWidth > 0) {
            const splitX = Math.round(cw * (splitPct * 0.01));
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, splitX, ch);
            ctx.clip();
            ctx.drawImage(imgBefore, 0, 0, cw, ch);
            ctx.restore();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(splitX, 0);
            ctx.lineTo(splitX, ch);
            ctx.stroke();
          }
          return {
            dataUri: cv.toDataURL('image/png'),
            nativeWidth: nw,
            nativeHeight: nh,
            timestampSec: null,
            viewKey: `split:${Math.round(splitPct)}`,
            viewLabel: `A/B Split ${Math.round(splitPct)}% (${itemA.fileName} | ${itemB.fileName})`
          };
        }
      });
      return card;
    });

    replaceTokenWithStudioCard(LOCAL_MODEL_TOKEN_REGEX, (tm) => {
      const rawM = (tm[1] || '').trim();
      const tail = (tm[2] || '').trim();
      const itemM = resolveStudioItem(rawM, tail);
      if (!itemM.relPath || /[\$\{\}<>\x60]/.test(itemM.relPath)) return null;
      const studioKey = `model:${itemM.ws}:${itemM.relPath}`;
      if (responseEl.querySelector(`.mcp-studio-model-card[data-studio-key="${CSS.escape(studioKey)}"]`)) return null;

      const card = document.createElement('div');
      card.className = 'mcp-inline-media-card mcp-studio-card mcp-studio-model-card';
      card.setAttribute('data-studio-key', studioKey);
      card.setAttribute('data-media-src', itemM.url);

      const header = document.createElement('div');
      header.className = 'mcp-studio-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `🧊 Three.js Modeling Studio: ${itemM.fileName}`;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'mcp-studio-meta';
      metaSpan.textContent = 'Orbit · Shift/Right-Drag Pan · Scroll Zoom';
      header.append(titleSpan, metaSpan);

      const stage = document.createElement('div');
      stage.className = 'mcp-model-stage';
      const canvas = document.createElement('canvas');
      canvas.className = 'mcp-model-canvas';
      canvas.width = 720;
      canvas.height = 420;
      const hudEl = document.createElement('div');
      hudEl.className = 'mcp-model-hud';
      hudEl.textContent = `Loading ${itemM.fileName}…`;
      stage.append(canvas, hudEl);

      const subToolbar = document.createElement('div');
      subToolbar.className = 'mcp-studio-subtoolbar';
      const pinBanner = document.createElement('div');
      pinBanner.className = 'mcp-3d-pin-banner';

      const state = { yaw: 0.52, pitch: 0.22, dist: 2.65, autoSpin: true, shaderMode: 'shaded', dragging: false, lastX: 0, lastY: 0, redraw: () => {} };
      const bindTurntableCanvasEvents = (targetCanvas) => {
        targetCanvas.addEventListener('pointerdown', (ev) => {
          state.dragging = true;
          state.lastX = ev.clientX;
          state.lastY = ev.clientY;
          try { targetCanvas.setPointerCapture(ev.pointerId); } catch {}
        });
        targetCanvas.addEventListener('pointermove', (ev) => {
          if (!state.dragging) return;
          const dx = ev.clientX - state.lastX;
          const dy = ev.clientY - state.lastY;
          state.lastX = ev.clientX;
          state.lastY = ev.clientY;
          state.yaw += dx * 0.011;
          state.pitch = Math.max(-1.45, Math.min(1.45, state.pitch + dy * 0.011));
          state.redraw();
        });
        targetCanvas.addEventListener('pointerup', () => { state.dragging = false; });
        targetCanvas.addEventListener('pointercancel', () => { state.dragging = false; });
        targetCanvas.addEventListener('wheel', (ev) => {
          ev.preventDefault();
          state.dist = Math.max(1.05, Math.min(7.5, state.dist * (ev.deltaY > 0 ? 1.09 : 0.92)));
          state.redraw();
        }, { passive: false });
      };
      bindTurntableCanvasEvents(canvas);

      const toolbar = document.createElement('div');
      toolbar.className = 'mcp-studio-toolbar';
      const mkBtn = (label, active, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mcp-studio-btn' + (active ? ' is-active' : '');
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };
      let bShaded, bClay, bWire, bSpin, bReset;
      const setShader = (m) => {
        state.shaderMode = m;
        for (const [b, k] of [[bShaded, 'shaded'], [bClay, 'clay'], [bWire, 'wire']]) {
          const on = k === m;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        state.redraw();
      };
      bShaded = mkBtn('☀ Shaded', true, () => setShader('shaded'));
      bClay = mkBtn('🗿 Clay', false, () => setShader('clay'));
      bWire = mkBtn('🕸 Wireframe', false, () => setShader('wire'));
      bSpin = mkBtn('↻ Auto-Spin', true, () => {
        state.autoSpin = !state.autoSpin;
        bSpin.classList.toggle('is-active', state.autoSpin);
        bSpin.setAttribute('aria-pressed', state.autoSpin ? 'true' : 'false');
      });
      bReset = mkBtn('⌖ Reset', false, () => {
        state.yaw = 0.52; state.pitch = 0.22; state.dist = 2.65;
        state.redraw();
      });
      toolbar.append(bShaded, bClay, bWire, bSpin, bReset);

      let loadingGlb = false;
      let studioHandle = null;
      card._mcpTryHydrate = () => {
        const freshM = resolveStudioItem(rawM, tail);
        if (!card.getAttribute('data-mcp-hydrated') && (!loadingGlb || freshM.dataUri)) {
          loadingGlb = true;
          if (hudEl) hudEl.textContent = `⏳ Loading ${freshM.fileName || '3D model'}…`;
          fetchStudioDataUri(freshM.dataUri || freshM.url, (dUri) => {
            loadingGlb = false;
            if (hudEl) hudEl.textContent = `⏳ Mounting Three.js Studio (${freshM.fileName || '3D model'})…`;
            void ensureVendorBundleLoaded('three').then(() => {
              if (window.MCPThreeStudio && typeof window.MCPThreeStudio.mountThreeModelingStudio === 'function') {
                window.MCPThreeStudio.mountThreeModelingStudio({
                  card,
                  stageEl: stage,
                  canvas,
                  hudEl,
                  toolbarEl: toolbar,
                  subToolbarEl: subToolbar,
                  pinBannerEl: pinBanner,
                  source: dUri,
                  fileName: freshM.fileName
                }).then((handle) => {
                  studioHandle = handle;
                  card._mcpThreeStudio = handle;
                  if (card.classList.contains('is-collapsed')) {
                    handle.setCollapsed(true);
                  }
                }).catch(() => {
                  let fallbackCanvas = canvas;
                  if (!canvas.getContext('2d')) {
                    fallbackCanvas = document.createElement('canvas');
                    fallbackCanvas.className = canvas.className;
                    fallbackCanvas.width = canvas.width;
                    fallbackCanvas.height = canvas.height;
                    canvas.replaceWith(fallbackCanvas);
                    bindTurntableCanvasEvents(fallbackCanvas);
                  }
                  mountGlbTurntableViewer(card, fallbackCanvas, hudEl, dUri, freshM.fileName, state);
                });
              } else {
                mountGlbTurntableViewer(card, canvas, hudEl, dUri, freshM.fileName, state);
              }
            });
          }, true, () => {
            loadingGlb = false;
            if (hudEl) {
              hudEl.textContent = `⚠ Could not load ${freshM.fileName || '3D model'} — click to retry`;
              hudEl.style.cursor = 'pointer';
              hudEl.onclick = () => { hudEl.onclick = null; card._mcpTryHydrate(); };
            }
          });
        }
      };
      let prevAutoSpinBeforeCollapse = null;
      card._mcpOnCollapseChange = (isCollapsed) => {
        if (studioHandle && typeof studioHandle.setCollapsed === 'function') {
          studioHandle.setCollapsed(isCollapsed);
          return;
        }
        if (isCollapsed) {
          prevAutoSpinBeforeCollapse = state.autoSpin;
          state.autoSpin = false;
        } else {
          if (prevAutoSpinBeforeCollapse !== null) {
            state.autoSpin = prevAutoSpinBeforeCollapse;
            prevAutoSpinBeforeCollapse = null;
          }
          requestAnimationFrame(() => state.redraw());
        }
      };
      card._mcpTryHydrate();

      card.append(header, stage, toolbar, subToolbar, pinBanner);
      attachCollapsibleHeaderToCard(card, { prefKey: studioKey, studioHeader: header });
      attachInteractiveAnnotatorToCard(card, {
        mediaKind: '3d',
        stageEl: stage,
        fileName: itemM.fileName,
        sourcePath: itemM.relPath,
        workspace: itemM.ws || '',
        peerNode: Boolean(itemM.url?.includes('node=peer')),
        captureSnapshot: async () => {
          if (card._mcpThreeStudio && typeof card._mcpThreeStudio.captureViewportSnapshot === 'function') {
            const snap = card._mcpThreeStudio.captureViewportSnapshot();
            const c = snap.camera || {};
            return {
              dataUri: snap.dataUri,
              nativeWidth: snap.width || canvas.width || 720,
              nativeHeight: snap.height || canvas.height || 420,
              timestampSec: null,
              viewKey: `3d:${c.yaw}:${c.pitch}:${c.dist}:${c.shaderMode}`,
              viewLabel: `3D View • ${itemM.fileName} (${c.shaderMode || 'pbr'})`
            };
          }
          let dUri = '';
          try { state.redraw(); dUri = canvas.toDataURL('image/png'); } catch {}
          return {
            dataUri: dUri,
            nativeWidth: canvas.width || 720,
            nativeHeight: canvas.height || 420,
            timestampSec: null,
            viewKey: `3d:${state.yaw.toFixed(2)}:${state.pitch.toFixed(2)}`,
            viewLabel: `3D View • ${itemM.fileName}`
          };
        },
        enrichRegion: async (normRect) => {
          if (card._mcpThreeStudio && typeof card._mcpThreeStudio.raycastRegionRect === 'function') {
            const threeD = card._mcpThreeStudio.raycastRegionRect(normRect);
            return {
              threeD,
              viewLabel: threeD?.mesh
                ? `3D • mesh="${threeD.mesh}"${threeD.xyz ? ` xyz=(${threeD.xyz.join(',')})` : ''}`
                : `3D View • ${itemM.fileName}`
            };
          }
          return {};
        }
      });
      return card;
    });

    replaceTokenWithStudioCard(LOCAL_THREEJS_TOKEN_REGEX, (tm) => {
      const rawT = (tm[1] || '').trim();
      const tail = (tm[2] || '').trim();
      const itemT = resolveStudioItem(rawT, tail);
      if (!itemT.relPath || /[\$\{\}<>\x60]/.test(itemT.relPath)) return null;
      if (/\.(?:glb|obj)$/i.test(itemT.relPath)) {
        return null;
      }
      const studioKey = `threejs:${itemT.ws}:${itemT.relPath}`;
      if (responseEl.querySelector(`.mcp-studio-threejs-card[data-studio-key="${CSS.escape(studioKey)}"]`)) return null;

      const card = document.createElement('div');
      card.className = 'mcp-inline-media-card mcp-studio-card mcp-studio-threejs-card';
      card.setAttribute('data-studio-key', studioKey);
      card.setAttribute('data-media-src', itemT.url);

      const header = document.createElement('div');
      header.className = 'mcp-studio-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `🌐 Three.js Interactive Scene: ${itemT.fileName}`;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'mcp-studio-meta';
      metaSpan.textContent = 'WebGL Live Canvas · Select & Comment';
      header.append(titleSpan, metaSpan);

      const stage = document.createElement('div');
      stage.className = 'mcp-threejs-stage';
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.title = `Three.js Scene: ${itemT.fileName}`;
      stage.appendChild(iframe);

      let loadingHtml = false;
      const injectCaptureBridgeIntoHtml = (rawHtml) => {
        const bridgeScript = `<script>(function(){try{const orig=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,a){if(t==='webgl'||t==='webgl2'||t==='experimental-webgl'){a=Object.assign({},a||{},{preserveDrawingBuffer:true});}return orig.call(this,t,a);};window.addEventListener('message',function(ev){if(!ev.data||ev.data.type!=='MCP_CAPTURE_THREEJS_FRAME')return;const cvs=[...document.querySelectorAll('canvas')];const out=document.createElement('canvas');const main=cvs[0];out.width=(main&&main.width)||800;out.height=(main&&main.height)||450;const ctx=out.getContext('2d');ctx.fillStyle='#070b12';ctx.fillRect(0,0,out.width,out.height);for(const c of cvs){try{ctx.drawImage(c,0,0,out.width,out.height);}catch{}}let ray=null;if(typeof window.__MCP_THREE_RAYCAST__==='function'){try{ray=window.__MCP_THREE_RAYCAST__(ev.data.normRect);}catch{}}parent.postMessage({type:'MCP_THREEJS_FRAME_RESULT',reqId:ev.data.reqId,dataUri:out.toDataURL('image/png'),width:out.width,height:out.height,threeD:ray},'*');});}catch{}})();<` + `/script>`;
        if (/<head[^>]*>/i.test(rawHtml)) {
          return rawHtml.replace(/<head[^>]*>/i, (m) => m + bridgeScript);
        }
        return bridgeScript + rawHtml;
      };

      card._mcpTryHydrate = async () => {
        if (card.getAttribute('data-mcp-hydrated') || loadingHtml) return;
        loadingHtml = true;
        try {
          let htmlText = '';
          if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
            const extResp = await new Promise((resolve) => {
              chrome.runtime.sendMessage({ type: 'MCP_FETCH_TEXT_ASSET', url: itemT.url }, (r) => resolve(r || null));
            });
            if (extResp?.ok && typeof extResp.text === 'string') htmlText = extResp.text;
          }
          if (!htmlText) {
            const r = await fetch(itemT.url, { credentials: 'omit', cache: 'no-store' });
            if (r.ok) htmlText = await r.text();
          }
          if (htmlText) {
            iframe.srcdoc = injectCaptureBridgeIntoHtml(htmlText);
            card.setAttribute('data-mcp-hydrated', 'threejs-ready');
          }
        } catch {} finally {
          loadingHtml = false;
        }
      };
      void card._mcpTryHydrate();

      const requestIframeSnapshot = (normRect = null) => new Promise((resolve) => {
        const reqId = 'cap_' + Date.now() + '_' + Math.random().toString(36).slice(2);
        let done = false;
        const onMsg = (ev) => {
          if (ev.data?.type !== 'MCP_THREEJS_FRAME_RESULT' || ev.data.reqId !== reqId) return;
          done = true;
          window.removeEventListener('message', onMsg);
          resolve(ev.data);
        };
        window.addEventListener('message', onMsg);
        try { iframe.contentWindow?.postMessage({ type: 'MCP_CAPTURE_THREEJS_FRAME', reqId, normRect }, '*'); } catch {}
        setTimeout(() => {
          if (!done) {
            window.removeEventListener('message', onMsg);
            resolve({ dataUri: '', width: 860, height: 440, threeD: null });
          }
        }, 600);
      });

      card.append(header, stage);
      attachCollapsibleHeaderToCard(card, { prefKey: studioKey, studioHeader: header });
      attachInteractiveAnnotatorToCard(card, {
        mediaKind: 'threejs',
        stageEl: stage,
        fileName: itemT.fileName,
        sourcePath: itemT.relPath,
        workspace: itemT.ws || '',
        peerNode: Boolean(itemT.url?.includes('node=peer')),
        captureSnapshot: async () => {
          const snap = await requestIframeSnapshot(null);
          return {
            dataUri: snap.dataUri || '',
            nativeWidth: snap.width || 860,
            nativeHeight: snap.height || 440,
            timestampSec: null,
            viewKey: `threejs:${Date.now()}`,
            viewLabel: `Three.js Scene • ${itemT.fileName}`
          };
        },
        enrichRegion: async (normRect) => {
          const snap = await requestIframeSnapshot(normRect);
          return snap.threeD ? { threeD: snap.threeD } : {};
        }
      });
      return card;
    });

    for (const pendingStudio of responseEl.querySelectorAll('.mcp-studio-card:not([data-mcp-hydrated])')) {
      if (typeof pendingStudio._mcpTryHydrate === 'function') {
        pendingStudio._mcpTryHydrate();
        mountedAny = true;
      }
    }

    return mountedAny;
  }

  function hydrateMediaInResponse(responseEl, extraItems = []) {
    if (!responseEl) return;
    sanitizeLiveHttpMediaInDom(responseEl);
    const candidates = extractMediaCandidatesFromResponse(responseEl, extraItems);
    const studioMounted = hydrateStudioCardsInResponse(responseEl);
    if (!candidates.length) {
      if (studioMounted) {
        hydratedMediaNodes.add(responseEl);
        syncTurnMediaControls(responseEl);
      }
      return;
    }
    hydratedMediaNodes.add(responseEl);

    let container = responseEl.querySelector('.mcp-inline-media-gallery:not(.mcp-media-turn-controls)');
    const ensureGalleryContainer = () => {
      if (!container) {
        container = document.createElement('div');
        container.className = 'mcp-inline-media-gallery';
        responseEl.appendChild(container);
      }
      return container;
    };
    const safeDirectSrc = (u, dUri) => {
      if (dUri && dUri.startsWith('data:')) {
        if (!isFixture && location.protocol === 'https:' && /\.(mp4|webm|mov|ogv|mp3|wav|ogg)(?:[?&#]|$)/i.test(u)) {
          return dataUriToBlobUrl(dUri, u) || dUri;
        }
        return dUri;
      }
      if (!isFixture && location.protocol === 'https:' && typeof u === 'string' && u.startsWith('http://')) return '';
      return u;
    };
    for (const entry of candidates.slice(0, 50)) {
      const cleanUrl = entry.url;
      const mKey = entry.key || canonicalMediaKey(cleanUrl) || cleanUrl;
      const baseKeyNoWs = stripKeyWs(mKey);
      let existingCard = responseEl.querySelector('.mcp-inline-media-card[data-media-key="' + CSS.escape(mKey) + '"]') || responseEl.querySelector('.mcp-inline-media-card[data-media-src="' + CSS.escape(cleanUrl) + '"]');
      if (!existingCard && baseKeyNoWs && baseKeyNoWs !== mKey) {
        const unqual = responseEl.querySelector('.mcp-inline-media-card[data-media-key="' + CSS.escape(baseKeyNoWs) + '"]');
        if (unqual) {
          unqual.setAttribute('data-media-key', mKey);
          unqual.setAttribute('data-media-src', cleanUrl);
          existingCard = unqual;
        }
      }
      if (existingCard) {
        const existingMedia = existingCard.querySelector('img, video, audio');
        if (existingMedia && (existingMedia.tagName === 'VIDEO' || existingMedia.tagName === 'AUDIO')) {
          if (existingMedia.getAttribute('data-mcp-video-quality') === 'full' && existingMedia.getAttribute('data-mcp-bound-src') && !existingMedia.error) {
            continue;
          }
          if (!existingMedia.getAttribute('data-mcp-hydrated') || existingMedia.getAttribute('data-mcp-video-quality') === 'preview') {
            upgradeImgToDataUri(existingMedia, cleanUrl, entry.dataUri);
          }
          continue;
        }
        const dUri = entry.dataUri || getCachedDataUri(cleanUrl);
        if (existingMedia && dUri) {
          applyHydratedDataUriToDom(existingMedia, cleanUrl, dUri);
        } else if (existingMedia && !existingMedia.getAttribute('data-mcp-hydrated')) {
          upgradeImgToDataUri(existingMedia, cleanUrl, entry.dataUri);
        }
        continue;
      }
      const card = document.createElement('div');
      card.className = 'mcp-inline-media-card';
      card.setAttribute('data-media-src', cleanUrl);
      card.setAttribute('data-media-key', mKey);

      const urlObj = (() => { try { return new URL(cleanUrl, location.origin); } catch { return null; } })();
      const defaultName = urlObj ? decodeURIComponent(urlObj.pathname.split('/').pop() || 'media') : 'media';
      const fileName = entry.fileName || defaultName;
      const isVideo = /\.(mp4|webm|mov|ogv)(?:\?|$)/i.test(cleanUrl);
      const isAudio = /\.(mp3|wav|ogg|m4a|flac|aac|opus)(?:\?|$)/i.test(cleanUrl);
      const hydratedDataUri = entry.dataUri || getCachedDataUri(cleanUrl) || null;
      const initialSrc = safeDirectSrc(cleanUrl, hydratedDataUri);

      let visualStageHost = null;
      if (isVideo) {
        visualStageHost = document.createElement('div');
        visualStageHost.className = 'mcp-annot-stage-host';
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.controls = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.setAttribute('data-media-raw-src', cleanUrl);
        if (!hydratedDataUri && initialSrc) {
          video.src = initialSrc;
          video.setAttribute('data-mcp-bound-src', initialSrc);
        }
        visualStageHost.appendChild(video);
        card.appendChild(visualStageHost);
        upgradeImgToDataUri(video, cleanUrl, hydratedDataUri);
      } else if (isAudio) {
        visualStageHost = document.createElement('div');
        visualStageHost.className = 'mcp-annot-stage-host mcp-audio-stage-host';
        visualStageHost.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:10px;background:#070d19;border-radius:8px;';
        const waveCv = document.createElement('canvas');
        waveCv.className = 'mcp-inline-audio-wave';
        waveCv.width = 760;
        waveCv.height = 88;
        waveCv.style.cssText = 'width:100%;height:88px;display:block;border-radius:6px;background:#091224;border:1px solid rgba(148,163,184,0.28);cursor:crosshair;';
        const audio = document.createElement('audio');
        audio.controls = true;
        audio.style.width = '100%';
        audio.setAttribute('data-media-raw-src', cleanUrl);
        if (!hydratedDataUri && initialSrc) {
          audio.src = initialSrc;
          audio.setAttribute('data-mcp-bound-src', initialSrc);
        }
        visualStageHost.append(waveCv, audio);
        card.appendChild(visualStageHost);
        upgradeImgToDataUri(audio, cleanUrl, hydratedDataUri);
      } else {
        visualStageHost = document.createElement('div');
        visualStageHost.className = 'mcp-annot-stage-host';
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        img.alt = fileName;
        img.setAttribute('data-media-raw-src', cleanUrl);

        const zoomBar = document.createElement('div');
        zoomBar.className = 'mcp-image-zoom-bar';
        const zoomBtnsWrap = document.createElement('div');
        zoomBtnsWrap.className = 'mcp-image-zoom-btns';
        const zoomReadout = document.createElement('span');
        zoomReadout.className = 'mcp-image-zoom-readout';
        zoomReadout.textContent = '1.0× · 2-Finger Pan & Zoom';

        const mkImgZoomBtn = (txt, pressed, onClick) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'mcp-image-zoom-btn' + (pressed ? ' is-active' : '');
          b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
          b.textContent = txt;
          b.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onClick(ev);
          });
          return b;
        };

        let btnZ1, btnZ2, btnZ4, btnZ8, btnZ1to1, btnResetPan, btnHdImg;
        let currentZoomVal = 1;
        const syncReadout = () => {
          const curMeta = mediaMetaCache.get(mKey);
          const qRank = curMeta?.imageQualityRank || (urlHasExplicitQuality(cleanUrl) ? inferMediaQualityRank(cleanUrl, curMeta) : 1);
          const dimText = (img.naturalWidth && img.naturalHeight)
            ? `${img.naturalWidth}×${img.naturalHeight}px`
            : (curMeta?.width && curMeta?.height ? `${curMeta.width}×${curMeta.height}px` : '');
          const qualLabel = qRank >= 3 ? 'Lossless HD' : (qRank === 2 ? '8K HQ' : '4K');
          zoomReadout.textContent = `${currentZoomVal.toFixed(1)}×${dimText ? ' · ' + dimText : ''} · ${qualLabel}`;
          if (btnHdImg) {
            const isFullReady = qRank >= 3 || (!curMeta?.previewCompressed && Boolean(img.naturalWidth));
            btnHdImg.classList.toggle('is-active', isFullReady);
            btnHdImg.setAttribute('aria-pressed', isFullReady ? 'true' : 'false');
            btnHdImg.textContent = isFullReady ? '✨ HD Ready' : '✨ HD';
          }
        };
        card._mcpSyncQualityUi = syncReadout;

        const triggerFullImageUpgrade = () => {
          const curMeta = mediaMetaCache.get(mKey);
          if ((curMeta?.imageQualityRank || 0) >= 3) {
            syncReadout();
            return;
          }
          const tier = (curMeta?.originalSize || 0) > 30 * 1024 * 1024 ? 'hq' : 'full';
          const hdUrl = buildHighResMediaUrl(cleanUrl, tier);
          if (!hdUrl) return;
          if (btnHdImg) btnHdImg.textContent = '⏳ Loading HD…';
          upgradeImgToDataUri(img, hdUrl, null);
        };

        const imgZoomCtrl = attachTwoFingerZoomPanController({
          stageEl: visualStageHost,
          getTargets: () => [img],
          getAnnotating: () => Boolean(visualStageHost.querySelector('.mcp-annot-overlay.is-selecting')),
          allowSingleFingerPan: true,
          useLayoutZoom: true,
          onRequestHd: triggerFullImageUpgrade,
          onZoomChange: (z) => {
            currentZoomVal = z;
            for (const [b, zv] of [[btnZ1, 1], [btnZ2, 2], [btnZ4, 4], [btnZ8, 8]]) {
              if (!b) continue;
              const on = Math.abs(z - zv) < 0.08;
              b.classList.toggle('is-active', on);
              b.setAttribute('aria-pressed', on ? 'true' : 'false');
            }
            if (btnResetPan) btnResetPan.style.display = z > 1.02 ? 'inline-flex' : 'none';
            syncReadout();
          }
        });

        btnZ1 = mkImgZoomBtn('1x', true, () => imgZoomCtrl.setZoom(1));
        btnZ2 = mkImgZoomBtn('2x', false, () => imgZoomCtrl.setZoom(2));
        btnZ4 = mkImgZoomBtn('4x', false, () => imgZoomCtrl.setZoom(4));
        btnZ8 = mkImgZoomBtn('8x', false, () => imgZoomCtrl.setZoom(8));
        btnZ1to1 = mkImgZoomBtn('1:1', false, () => {
          const baseW = img.offsetWidth / Math.max(1, imgZoomCtrl.getState().zoom);
          const dpr = window.devicePixelRatio || 1;
          const z1to1 = img.naturalWidth > 0 ? Math.max(1, Math.min(12, (img.naturalWidth / dpr) / Math.max(1, baseW))) : 2;
          imgZoomCtrl.setZoom(z1to1);
        });
        btnResetPan = mkImgZoomBtn('⌖ Center', false, () => imgZoomCtrl.reset());
        btnResetPan.style.display = 'none';
        btnHdImg = mkImgZoomBtn('✨ HD', false, () => triggerFullImageUpgrade());
        zoomBtnsWrap.append(btnZ1, btnZ2, btnZ4, btnZ8, btnZ1to1, btnResetPan, btnHdImg);
        zoomBar.append(zoomBtnsWrap, zoomReadout);

        img.addEventListener('dblclick', (ev) => {
          if (visualStageHost.querySelector('.mcp-annot-overlay.is-selecting')) return;
          imgZoomCtrl.setZoom(imgZoomCtrl.getState().zoom > 1.2 ? 1 : 2.5, ev.clientX, ev.clientY);
        });
        img.addEventListener('load', () => {
          img.style.visibility = '';
          if (img.naturalWidth && img.naturalHeight) {
            img.title = `${fileName} (${img.naturalWidth}×${img.naturalHeight}px)`;
          }
          syncReadout();
        });
        img.addEventListener('error', () => {
          if (!img.getAttribute('data-mcp-hydrated')) {
            img.removeAttribute('src');
            img.style.visibility = 'hidden';
          }
        });
        if (initialSrc) img.src = initialSrc;
        else img.style.visibility = 'hidden';
        visualStageHost.appendChild(img);
        card.append(visualStageHost, zoomBar);
        upgradeImgToDataUri(img, cleanUrl, hydratedDataUri);
      }

      const safeFallbackNav = toGuiMediaUrl(cleanUrl) || cleanUrl;
      const blobHref = (!isFixture && location.protocol === 'https:' && hydratedDataUri && isStreamMediaUrl(cleanUrl))
        ? (dataUriToBlobUrl(hydratedDataUri, mKey) || safeFallbackNav)
        : (isFixture ? (hydratedDataUri || safeFallbackNav) : safeFallbackNav);

      const meta = mediaMetaCache.get(mKey);
      if (meta?.previewCompressed) card.setAttribute('data-mcp-preview-compressed', 'true');
      const caption = document.createElement('div');
      caption.className = 'mcp-inline-media-caption';
      const label = document.createElement('span');
      label.textContent = '📁 Local MCP Media: ' + fileName;
      if (meta?.previewCompressed) {
        const pBadge = document.createElement('span');
        pBadge.className = 'mcp-preview-badge';
        pBadge.textContent = meta.originalSize > 0
          ? '⚡ Compressed Preview (Orig: ' + formatMediaBytes(meta.originalSize) + ')'
          : '⚡ Compressed Preview';
        label.appendChild(pBadge);
      }
      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'mcp-inline-media-actions';
      const bindLazyClickBlob = (anchorEl) => {
        anchorEl.setAttribute('data-mcp-fresh-blob-bound', '1');
        anchorEl.addEventListener('click', () => {
          const liveDataUri = getCachedDataUri(cleanUrl) || (mKey ? mediaDataUriCache.get(mKey) : null);
          if (!liveDataUri || !liveDataUri.startsWith('data:')) return;
          try {
            const cIdx = liveDataUri.indexOf(',');
            if (cIdx < 0) return;
            const hdr = liveDataUri.slice(5, cIdx);
            const mime = hdr.split(';')[0] || 'application/octet-stream';
            const bStr = atob(liveDataUri.slice(cIdx + 1));
            const u8 = new Uint8Array(bStr.length);
            for (let i = 0; i < bStr.length; i++) u8[i] = bStr.charCodeAt(i);
            const freshBlobUrl = URL.createObjectURL(new Blob([u8], { type: mime }));
            anchorEl.href = freshBlobUrl;
            setTimeout(() => { try { URL.revokeObjectURL(freshBlobUrl); } catch {} }, 120000);
          } catch {}
        });
      };
      const openLink = document.createElement('a');
      openLink.className = 'mcp-open-full-link';
      openLink.href = blobHref;
      openLink.target = '_blank';
      openLink.rel = 'noopener noreferrer';
      openLink.textContent = 'Open Full Size ↗';
      bindLazyClickBlob(openLink);
      const downloadLink = document.createElement('a');
      downloadLink.className = 'mcp-download-link';
      downloadLink.href = (!isFixture && blobHref === safeFallbackNav && safeFallbackNav.startsWith('http') && !safeFallbackNav.includes('download='))
        ? (safeFallbackNav + (safeFallbackNav.includes('?') ? '&' : '?') + 'download=1')
        : blobHref;
      downloadLink.download = fileName;
      downloadLink.textContent = '⬇ Download';
      bindLazyClickBlob(downloadLink);
      actionsWrap.append(openLink, downloadLink);
      caption.append(label, actionsWrap);
      card.appendChild(caption);
      const mediaIcon = isVideo ? '🎬' : (isAudio ? '🔊' : '🖼️');
      attachCollapsibleHeaderToCard(card, { prefKey: mKey, titleText: `${mediaIcon} ${fileName}` });
      if (isAudio && visualStageHost) {
        const itemWs = extractWsFromUrl(cleanUrl) || extractWsFromUrl(mKey) || '';
        const relSource = stripKeyWs(mKey).replace(/^\/media\//, '') || fileName;
        const studioHref = 'http://127.0.0.1:8788/audio-studio?ws=' + encodeURIComponent(itemWs || 'mcp') + '&path=' + encodeURIComponent(relSource);
        const studioLink = document.createElement('a');
        studioLink.href = studioHref;
        studioLink.target = '_blank';
        studioLink.rel = 'noopener noreferrer';
        studioLink.textContent = '🎛️ Audio Studio ↗';
        studioLink.style.cssText = 'font-weight:800;color:#ffffff !important;background:#000000 !important;border:1.5px solid #ffffff !important;text-decoration:none !important;margin-right:4px;';
        actionsWrap.prepend(studioLink);

        const audioNode = visualStageHost.querySelector('audio');
        const hostControls = card._mcpHeaderControlsHost || card.querySelector('.mcp-studio-header-right');
        const drawer = document.createElement('div');
        drawer.className = 'mcp-annot-panel';
        drawer.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:10px;background:#111b2e;border-top:1px solid rgba(148,163,184,0.28);color:#f8fafc;';
        card.appendChild(drawer);
        let drawerOpen = true;
        if (hostControls) {
          const hdrBtn = document.createElement('button');
          hdrBtn.type = 'button';
          hdrBtn.textContent = '✎ Review Audio (.md)';
          hdrBtn.style.cssText = 'background:#000000 !important;color:#ffffff !important;border:1.5px solid #ffffff !important;border-radius:6px;padding:4px 8px;font-size:11.5px;font-weight:700;cursor:pointer;';
          hdrBtn.addEventListener('click', (e) => { e.stopPropagation(); drawerOpen = !drawerOpen; drawer.style.display = drawerOpen ? 'flex' : 'none'; });
          hostControls.prepend(hdrBtn);
        }
        const ensureAudacityModules = async () => {
          if (window.MCPAudacityEditWidget?.mountAudacityAudioWorkbench) return window.MCPAudacityEditWidget;
          await ensureVendorBundleLoaded('audacity');
          if (window.MCPAudacityEditWidget?.mountAudacityAudioWorkbench) return window.MCPAudacityEditWidget;
          let baseOrigin = 'http://127.0.0.1:8788';
          try { if (cfg?.remoteNudgeUrl) baseOrigin = new URL(cfg.remoteNudgeUrl).origin; } catch {}
          for (const vFile of ['audacity-waveform-math.js', 'audacity-canvas-painter.js', 'audacity-selector-bar.js', 'audacity-edit-widget.js']) {
            await new Promise((resolve) => {
              const sc = document.createElement('script');
              sc.src = `${baseOrigin}/vendor/${vFile}`;
              sc.onload = resolve;
              sc.onerror = resolve;
              (document.head || document.documentElement).appendChild(sc);
            });
          }
          return window.MCPAudacityEditWidget;
        };
        void ensureAudacityModules().then((widget) => {
          if (!widget?.mountAudacityAudioWorkbench) return;
          widget.mountAudacityAudioWorkbench({
            stageHost: visualStageHost,
            drawerHost: drawer,
            audioEl: audioNode,
            fileName,
            studioHref,
            onSubmit: async (req) => {
              const saved = await submitAnnotationPayload({
                fileBaseName: fileName,
                sourcePath: relSource,
                mediaKind: 'audio',
                workspace: itemWs || bridgeActiveWorkspace || 'mcp',
                peerNode: Boolean(cleanUrl.includes('node=peer')),
                durationSec: req.durationSec ? Number(Number(req.durationSec).toFixed(3)) : null,
                saveMarkdown: true,
                imageBase64: req.imageBase64,
                overallComment: req.overallComment,
                annotations: req.annotations,
                nudgeCloud: false,
                conversationId: currentConversationId || ''
              });
              req.setStatus('✓ Saved ' + (saved.markdownPath || '.md'));
              if (req.sendToGemini) {
                let editor = findPromptEditor();
                if (editor) {
                  const targetConns = cleanUrl.includes('node=peer') ? ['Local MCP 2'] : detectActiveConnectors();
                  editor = await ensureMcpMentions(editor, targetConns) || editor;
                  const existingTxt = editorText(editor);
                  insertProceed(editor, existingTxt ? `${existingTxt}\n\n${saved.feedbackPrompt}` : saved.feedbackPrompt);
                  if (!generating()) {
                    await delay(250, true);
                    const sendBtns = [...document.querySelectorAll('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]')].filter(enabled);
                    if (sendBtns.length) triggerClick(sendBtns[sendBtns.length - 1]);
                  }
                }
              }
            }
          });
        });
      }
      if (visualStageHost && !isAudio) {
        const itemWs = extractWsFromUrl(cleanUrl) || extractWsFromUrl(mKey) || '';
        const relSource = stripKeyWs(mKey) || fileName;
        attachInteractiveAnnotatorToCard(card, {
          mediaKind: isVideo ? 'video' : 'image',
          stageEl: visualStageHost,
          fileName,
          sourcePath: relSource,
          workspace: itemWs,
          peerNode: Boolean(cleanUrl.includes('node=peer')),
          captureSnapshot: async () => {
            const safeExportCanvas = (c, labelTxt) => {
              try { return c.toDataURL('image/png'); }
              catch {
                const fb = document.createElement('canvas');
                fb.width = 960; fb.height = 540;
                const fx = fb.getContext('2d');
                fx.fillStyle = '#070d19'; fx.fillRect(0, 0, fb.width, fb.height);
                fx.strokeStyle = '#38bdf8'; fx.lineWidth = 2; fx.strokeRect(16, 16, fb.width - 32, fb.height - 32);
                fx.fillStyle = '#f8fafc'; fx.font = '700 20px system-ui,sans-serif';
                fx.fillText(String(labelTxt || 'Media Frame').slice(0, 72), 36, 276);
                return fb.toDataURL('image/png');
              }
            };
            if (isVideo) {
              const vidEl = visualStageHost.querySelector('video');
              const vw = vidEl?.videoWidth || 1280;
              const vh = vidEl?.videoHeight || 720;
              const cw = Math.min(1600, vw);
              const ch = Math.max(1, Math.round(vh * (cw / Math.max(1, vw))));
              const cv = document.createElement('canvas');
              cv.width = cw;
              cv.height = ch;
              const ctx = cv.getContext('2d');
              ctx.fillStyle = '#020617';
              ctx.fillRect(0, 0, cw, ch);
              if (vidEl && vidEl.readyState >= 2) {
                try { ctx.drawImage(vidEl, 0, 0, cw, ch); } catch {}
              }
              const tSec = Number((vidEl?.currentTime || 0).toFixed(2));
              return {
                dataUri: safeExportCanvas(cv, `${fileName} @ ${formatAnnotTimestamp(tSec)}`),
                nativeWidth: vw,
                nativeHeight: vh,
                timestampSec: tSec,
                viewKey: `t:${tSec.toFixed(2)}`,
                viewLabel: `Video Frame @ ${formatAnnotTimestamp(tSec)} (${fileName})`
              };
            }
            const imgEl = visualStageHost.querySelector('img');
            const iw = imgEl?.naturalWidth || imgEl?.width || 1024;
            const ih = imgEl?.naturalHeight || imgEl?.height || 768;
            const cw = Math.min(1600, iw);
            const ch = Math.max(1, Math.round(ih * (cw / Math.max(1, iw))));
            const cv = document.createElement('canvas');
            cv.width = cw;
            cv.height = ch;
            const ctx = cv.getContext('2d');
            ctx.fillStyle = '#020617';
            ctx.fillRect(0, 0, cw, ch);
            if (imgEl && imgEl.naturalWidth > 0) {
              try { ctx.drawImage(imgEl, 0, 0, cw, ch); } catch {}
            }
            return {
              dataUri: safeExportCanvas(cv, fileName),
              nativeWidth: iw,
              nativeHeight: ih,
              timestampSec: null,
              viewKey: 'default',
              viewLabel: fileName
            };
          },
          onSelectRegion: (ann) => {
            if (isVideo && ann.timestampSec !== null && ann.timestampSec !== undefined) {
              const vidEl = visualStageHost.querySelector('video');
              if (vidEl) {
                try { vidEl.pause(); vidEl.currentTime = Number(ann.timestampSec) || 0; } catch {}
              }
            }
          }
        });
      }
      if (!mountCardInlineAtToken(responseEl, mKey, cleanUrl, card)) {
        ensureGalleryContainer().appendChild(card);
      }
    }
    syncTurnMediaControls(responseEl);
  }

  const settledHistoricalTurns = new WeakMap();
  let lastHydrateMediaCatalogSize = 0;
  function hydrateAllResponses(extraItemsForLatest = []) {
    const nodes = collectResponseContainers(document);
    const catalogChanged = mediaByPathCache.size !== lastHydrateMediaCatalogSize;
    lastHydrateMediaCatalogSize = mediaByPathCache.size;
    for (let i = 0; i < nodes.length; i++) {
      const resp = nodes[i];
      const isLast = i === nodes.length - 1;
      const hasExtra = Boolean(isLast && extraItemsForLatest && extraItemsForLatest.length);
      const isStreaming = resp.getAttribute('data-is-streaming') === 'true';
      if (!catalogChanged && !hasExtra && !isStreaming) {
        const tc = resp.textContent || '';
        const sig = `${resp.childElementCount}:${tc.length}:${tc.slice(-96)}`;
        if (settledHistoricalTurns.get(resp) === sig && !resp.querySelector('img[data-media-raw-src]:not([data-mcp-hydrated]), video[data-media-raw-src]:not([data-mcp-hydrated]), audio[data-media-raw-src]:not([data-mcp-hydrated]), .mcp-studio-card:not([data-mcp-hydrated])')) {
          continue;
        }
        hydrateMediaInResponse(resp, []);
        const postTc = resp.textContent || '';
        settledHistoricalTurns.set(resp, `${resp.childElementCount}:${postTc.length}:${postTc.slice(-96)}`);
        continue;
      }
      hydrateMediaInResponse(resp, hasExtra ? extraItemsForLatest : []);
      if (!isStreaming) {
        const postTc = resp.textContent || '';
        settledHistoricalTurns.set(resp, `${resp.childElementCount}:${postTc.length}:${postTc.slice(-96)}`);
      }
    }
  }

  function randomNonRepeatingDelay(minMs, maxMs, recordHistory = true) {
    const span = Math.max(0, maxMs - minMs);
    if (span === 0) return minMs;
    const buf = new Uint32Array(1);
    let picked = minMs;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (window.crypto?.getRandomValues) window.crypto.getRandomValues(buf);
      else buf[0] = Math.floor(Math.random() * 0x100000000);
      picked = minMs + (buf[0] % (span + 1));
      if (picked !== lastRandomDelayMs) break;
    }
    if (picked === lastRandomDelayMs) {
      picked = minMs + ((picked - minMs + 1) % (span + 1));
    }
    lastRandomDelayMs = picked;
    if (recordHistory) delayHistory.push(picked);
    return picked;
  }

  function nextActionDelayMs() {
    return randomNonRepeatingDelay(MIN_ACTION_DELAY_MS, MAX_ACTION_DELAY_MS, true);
  }

  function nextApprovalDelayMs() {
    return randomNonRepeatingDelay(MIN_APPROVAL_DELAY_MS, MAX_APPROVAL_DELAY_MS, isFixture);
  }

  function active() {
    return window._geminiAutoPilot && window._geminiAutoPilotController === controller;
  }

  function delay(ms, ignoreActive = false) {
    return new Promise(resolve => {
      if (!ignoreActive && !active()) return resolve(false);
      let settled = false;
      const timerId = ++bgTimerSeq;
      const done = (val = (ignoreActive ? true : active())) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ignoreActive) timers.delete(timer);
        bgTimerCallbacks.delete(timerId);
        resolve(ignoreActive ? true : val);
      };
      const timer = setTimeout(() => done(ignoreActive ? true : active()), ms);
      if (!ignoreActive) timers.set(timer, done);
      if (!isFixture && ms > 0) {
        bgTimerCallbacks.set(timerId, () => done(ignoreActive ? true : active()));
        try { bgPort?.postMessage({ type: 'MCP_BG_DELAY', id: timerId, ms }); } catch {}
      }
    });
  }

  function hostChainClear(el) {
    let cur = el;
    while (cur) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        if (cur.matches?.('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return false;
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
      }
      const root = cur.getRootNode?.();
      cur = cur.parentElement || (root instanceof ShadowRoot ? root.host : null);
    }
    return true;
  }

  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length) return false;
    return hostChainClear(el);
  }

  function enabled(el) {
    return visible(el) && !el.readOnly && !el.matches?.(':disabled');
  }

  function latestResponse() {
    const nodes = collectResponseContainers(document);
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  function hasNewerUser(response) {
    if (!response) return false;
    const users = document.querySelectorAll(USER_SELECTOR);
    if (!users.length) return false;
    const lastUser = users[users.length - 1];
    return Boolean(response.compareDocumentPosition(lastUser) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  function responseProgressSignature(el) {
    if (!el) return '';
    const hasBanner = Boolean(el.querySelector?.('.mcp-blank-thinking-banner'));
    const tc = hasBanner ? extractTextWithoutElements(el, '.mcp-blank-thinking-banner') : (el.textContent || '');
    const childCount = Math.max(0, (el.childElementCount || 0) - (hasBanner ? 1 : 0));
    return tc.length + ':' + childCount + ':' + tc.slice(-160);
  }

  function responseText(el) {
    if (!el) return '';
    if (el.querySelector?.('.mcp-blank-thinking-banner')) {
      return extractTextWithoutElements(el, '.mcp-blank-thinking-banner').trim();
    }
    return (el.innerText || el.textContent || '').trim();
  }

  function extractResponseTextWithoutCode(responseEl) {
    if (!responseEl) return '';
    return extractTextWithoutElements(responseEl, 'pre, model-thoughts, [data-test-id*="thought"], .thought-container, response-footer, .response-footer, message-actions, .message-actions, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token').trim();
  }

  function userQueryText(el) {
    const lines = el.querySelectorAll('.query-text-line');
    const raw = lines.length ? [...lines].map(responseText).join('\n').trim() : responseText(el);
    return raw.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/^You said[^\n]*\n?/i, '').trim() ||
      raw.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/^You said\s*/i, '').trim();
  }

  function normalizeConnectorLabel(val) {
    return (val || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/^@+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function canonicalConnectorLabel(val) {
    const norm = normalizeConnectorLabel(val);
    if (!norm) return '';
    if (/^local\s*mcp\s*2$/.test(norm) || /^remote-workspace-bridge\s*2$/.test(norm)) return 'Local MCP 2';
    if (/^local\s*mcp$/.test(norm) || /^remote-workspace-bridge$/.test(norm)) return 'Local MCP';
    if (/^s22\s*mcp$/.test(norm)) return 'S22 MCP';
    if (/^note\s*mcp$/.test(norm)) return 'Note MCP';
    const m = norm.match(/^local\s*mcp\s*(\d+)$/);
    if (m) return 'Local MCP ' + m[1];
    return (val || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/^@+/, '').replace(/\s+/g, ' ').trim();
  }

  function dedupeConnectorList(list) {
    const out = [];
    const seen = new Set();
    for (const raw of (Array.isArray(list) ? list : [])) {
      const canon = canonicalConnectorLabel(raw);
      const norm = normalizeConnectorLabel(canon);
      if (!norm || !CONNECTOR_PATTERN.test(canon) || seen.has(norm)) continue;
      seen.add(norm);
      out.push(canon);
    }
    return out;
  }

  function isEditorMentionCard(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.closest?.(AUXILIARY_SELECTOR)) return false;
    const clean = (el.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
    if (!CONNECTOR_PATTERN.test(clean)) return false;
    if (el.hasAttribute('data-autopilot-fake-mention')) return false;
    if (el.matches?.(CHIP_SELECTOR)) return true;
    if (el.getAttribute('contenteditable') === 'false') return true;
    if (el.closest?.('[contenteditable="false"], ' + CHIP_SELECTOR)) return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(?:mention|chip|blot|extension|connector|pill)/i.test(cls)) return true;
    for (const attr of (el.getAttributeNames ? el.getAttributeNames() : [])) {
      if (/^data-(?:mention|quill|blot|extension|tool|id|value|label)/i.test(attr)) return true;
    }
    return false;
  }

  function isMention(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.closest?.(EDITOR_SELECTOR + ', rich-textarea, .input-area')) {
      return isEditorMentionCard(el);
    }
    const clean = (el.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
    return el.matches?.(CHIP_SELECTOR) || (el.matches?.('strong, b, span, a, [contenteditable="false"]') && CONNECTOR_PATTERN.test(clean));
  }

  function extractMentionsFromTurn(turnEl) {
    if (!turnEl) return [];
    const found = [];
    const seen = new Set();
    const add = rawLabel => {
      const clean = (rawLabel || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/^@+/, '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const norm = clean.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        found.push(clean);
      }
    };
    for (const node of turnEl.querySelectorAll('strong, b, span, a, [contenteditable="false"], ' + CHIP_SELECTOR)) {
      const clean = (node.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
      const m = clean.match(CONNECTOR_PATTERN);
      if (m) add(m[1]);
    }
    const raw = userQueryText(turnEl);
    const prefixMatch = raw.match(CONNECTOR_MULTI_PREFIX_PATTERN);
    if (prefixMatch) {
      CONNECTOR_GLOBAL_PATTERN.lastIndex = 0;
      let m;
      while ((m = CONNECTOR_GLOBAL_PATTERN.exec(prefixMatch[0])) !== null) {
        add(m[1]);
      }
    }
    return found;
  }

  function isEditableCandidate(el) {
    if (!enabled(el)) return false;
    if (el.closest?.(RESPONSE_SELECTOR + ', ' + USER_SELECTOR + ', [role="dialog"], dialog, ' + AUXILIARY_SELECTOR + ', ' + CHIP_SELECTOR)) return false;
    let cur = el;
    while (cur) {
      if (cur.nodeType === Node.ELEMENT_NODE && cur.matches?.(RESPONSE_SELECTOR + ', [role="dialog"], dialog, ' + AUXILIARY_SELECTOR)) return false;
      const root = cur.getRootNode?.();
      cur = cur.parentElement || (root instanceof ShadowRoot ? root.host : null);
    }
    if (el.matches?.('textarea, input')) {
      const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').toLowerCase();
      if (label.includes('fallback') && el.getBoundingClientRect().width <= 4) return false;
      return true;
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === 'false' || (ce === null && !el.isContentEditable)) return false;
    return true;
  }

  function collectComposerEditors() {
    const results = [];
    const seen = new Set();
    const visitRoot = root => {
      if (!root) return;
      for (const el of root.querySelectorAll?.(EDITOR_SELECTOR) || []) {
        if (!seen.has(el) && isEditableCandidate(el)) {
          seen.add(el);
          results.push(el);
        }
      }
      for (const node of root.querySelectorAll?.('*') || []) {
        if (node.shadowRoot) visitRoot(node.shadowRoot);
      }
    };
    for (const comp of document.querySelectorAll(COMPOSER_SELECTOR)) {
      visitRoot(comp);
      if (comp.shadowRoot) visitRoot(comp.shadowRoot);
    }
    if (!results.length) {
      for (const el of document.querySelectorAll(EDITOR_SELECTOR)) {
        if (!seen.has(el) && isEditableCandidate(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    }
    return results;
  }

  function findPromptEditor() {
    const editors = collectComposerEditors();
    return editors.find(el => el.matches?.('.ql-editor')) ||
      editors.find(el => el.isContentEditable || el.hasAttribute?.('contenteditable')) ||
      editors[0] || null;
  }

  function detectConversationConnectorsStrict() {
    const editor = findPromptEditor();
    if (editor) {
      const cardsInEditor = dedupeConnectorList(getEditorMentionCards(editor).map(n => canonicalConnectorLabel(n.textContent)));
      if (cardsInEditor.length) return cardsInEditor;
    }
    const userTurns = document.querySelectorAll(USER_SELECTOR);
    for (let i = userTurns.length - 1; i >= 0; i--) {
      const found = dedupeConnectorList(extractMentionsFromTurn(userTurns[i]));
      if (found.length) return found;
      const rawTxt = userTurns[i].textContent || '';
      const atHits = [];
      const atRe = /@((?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?))\b/gi;
      let am;
      while ((am = atRe.exec(rawTxt)) !== null) atHits.push(am[1]);
      const dedupAt = dedupeConnectorList(atHits);
      if (dedupAt.length) return dedupAt;
    }
    const fromDrawers = [];
    for (const root of collectAllRoots(document)) {
      for (const node of root.querySelectorAll?.('.tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(node)) continue;
        const txt = node.textContent || '';
        CONNECTOR_GLOBAL_PATTERN.lastIndex = 0;
        let m;
        while ((m = CONNECTOR_GLOBAL_PATTERN.exec(txt)) !== null) {
          fromDrawers.push(m[1]);
        }
      }
    }
    for (const resp of collectResponseContainers(document)) {
      for (const node of resp.querySelectorAll?.('extension-processing, mat-expansion-panel-header, .tool-call-card') || []) {
        if (isToolbarOrOverlayChrome(node)) continue;
        const txt = node.textContent || '';
        CONNECTOR_GLOBAL_PATTERN.lastIndex = 0;
        let m;
        while ((m = CONNECTOR_GLOBAL_PATTERN.exec(txt)) !== null) {
          fromDrawers.push(m[1]);
        }
      }
    }
    return dedupeConnectorList(fromDrawers);
  }

  function detectActiveConnectors(overrideConnectors) {
    if (Array.isArray(overrideConnectors) && overrideConnectors.length) {
      const cleaned = dedupeConnectorList(overrideConnectors);
      if (cleaned.length) {
        lastDetectedConnectors = cleaned;
        return lastDetectedConnectors;
      }
    }
    if (typeof overrideConnectors === 'string' && overrideConnectors.trim()) {
      const found = [];
      CONNECTOR_GLOBAL_PATTERN.lastIndex = 0;
      let m;
      while ((m = CONNECTOR_GLOBAL_PATTERN.exec(overrideConnectors)) !== null) {
        found.push(m[1]);
      }
      const deduped = dedupeConnectorList(found.length ? found : [overrideConnectors]);
      if (deduped.length) {
        lastDetectedConnectors = deduped;
        return lastDetectedConnectors;
      }
    }
    const strictFound = detectConversationConnectorsStrict();
    if (strictFound.length) {
      lastDetectedConnectors = strictFound;
      return strictFound;
    }
    if (typeof lastBridgeState?.serverName === 'string' && CONNECTOR_PATTERN.test(lastBridgeState.serverName.trim())) {
      lastDetectedConnectors = dedupeConnectorList([lastBridgeState.serverName.trim()]);
      return lastDetectedConnectors;
    }
    const fallback = dedupeConnectorList(lastDetectedConnectors);
    return fallback.length ? fallback : ['Local MCP'];
  }

  function detectActiveConnector(overrideConnectors) {
    return detectActiveConnectors(overrideConnectors).join(' + ');
  }

  function editorText(el, stripPlainConnectorPrefixes = true) {
    if (!el) return '';
    if (el.matches?.('textarea, input')) {
      const v = (el.value || '').trim();
      return stripPlainConnectorPrefixes ? v.replace(CONNECTOR_MULTI_PREFIX_PATTERN, '').trim() : v;
    }
    function text(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.tagName === 'BR') return '\n';
      if (node !== el && (isEditorMentionCard(node) || node.matches?.(AUXILIARY_SELECTOR + ', ' + CHIP_SELECTOR))) return '';
      const inner = [...node.childNodes].map(text).join('');
      return (node !== el && /^(?:P|DIV|LI|BLOCKQUOTE|PRE|H[1-6])$/.test(node.tagName)) ? inner + '\n' : inner;
    }
    const raw = text(el).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    return stripPlainConnectorPrefixes ? raw.replace(CONNECTOR_MULTI_PREFIX_PATTERN, '').trim() : raw;
  }

  function generating() {
    return [...document.querySelectorAll('button[aria-label="Stop response" i], button[aria-label="Stop generating" i], button[aria-label="Stop" i], .stop-generating-button')].some(visible) ||
      Boolean(latestResponse()?.getAttribute('data-is-streaming') === 'true');
  }

  function completed(response) {
    if (!response) return false;
    if (response.getAttribute('data-is-streaming') === 'false') return true;
    const footerSel = 'response-footer, .response-footer, message-actions, .message-actions, button[aria-label*="Good response" i], button[aria-label*="Copy" i], button[data-test-id="like-button"]';
    const scope = (response.parentElement && response.parentElement !== document.body && response.parentElement !== document.querySelector('main')) ? response.parentElement : response;
    if ([...scope.querySelectorAll(footerSel)].some(visible)) return true;
    if ([...document.querySelectorAll('main > .response-footer, main > response-footer')].some(visible)) return true;
    const cleanText = extractResponseTextWithoutCode(response);
    return MAGIC_WORD_PATTERN.test(cleanText) || REFUSAL_PATTERN.test(cleanText);
  }

  function hasChallenge() {
    for (const alertEl of document.querySelectorAll('[role="alert"], .captcha-container, iframe[src*="recaptcha" i]')) {
      if (!visible(alertEl)) continue;
      if (alertEl.tagName === 'IFRAME' || /unusual activity|verify you are human|captcha|rate limit/i.test(alertEl.textContent || '')) {
        return true;
      }
    }
    return false;
  }

  function computeMaxBridgeNudgeSeq(data) {
    let maxId = Math.max(Number(data?.latestSeq) || 0, Number(data?.seq) || 0, Number(data?.nudgeId) || 0);
    if (Array.isArray(data?.outbox)) {
      for (const item of data.outbox) {
        const itemSeq = Math.max(Number(item?.nudgeId) || 0, Number(item?.seq) || 0);
        if (itemSeq > maxId) maxId = itemSeq;
      }
    }
    return maxId;
  }

  function preseedSettledResponsesAtBoot() {
    if (isFixture || generating()) return;
    try {
      for (const resp of collectResponseContainers(document)) {
        if (completed(resp)) {
          processedResponses.add(resp);
          const rt = responseText(resp);
          if (rt && !isBlankFinishedThinkingResponse(resp)) processedTexts.add(rt);
        }
      }
    } catch {}
  }

  function syncConversationContextOnUrlChange() {
    const nextConvId = getConversationId(location.href);
    if (nextConvId === currentConversationId) return false;
    const wasRootPromotion = currentConversationId === 'root' && Boolean(nextConvId) && nextConvId !== 'root';
    currentConversationId = nextConvId;
    conversationEnteredWallMs = Date.now();
    if (wasRootPromotion) {
      if (lastBridgeState) {
        lastNudgeId = Math.max(lastNudgeId ?? 0, computeMaxBridgeNudgeSeq(lastBridgeState));
      }
    } else {
      pending = null;
      candidate = null;
      wasRunningJobs = false;
      consecutiveRefusals = 0;
      consecutiveBlankThinking = 0;
      lastAutoContinuedResponse = null;
      lastObservedRespText = '';
      lastDomProgressAt = Date.now();
      conversationOwnedJobIds.clear();
      lastDetectedConnectors = Array.isArray(config.defaultConnectors) && config.defaultConnectors.length
        ? [...config.defaultConnectors]
        : [];
      lastNudgeId = lastBridgeState
        ? computeMaxBridgeNudgeSeq(lastBridgeState)
        : (config.honorInitialNudge ? 0 : null);
      preseedSettledResponsesAtBoot();
    }
    return !wasRootPromotion;
  }

  function isAllowedRootToConvPromotion(prevHref, currHref) {
    try {
      const prev = new URL(prevHref, location.origin);
      const curr = new URL(currHref, location.origin);
      return prev.origin === curr.origin && /^\/(?:u\/\d+\/)?app\/?$/.test(prev.pathname) && /^\/(?:u\/\d+\/)?app\/[^/]+$/.test(curr.pathname);
    } catch {
      return false;
    }
  }

  function guard() {
    if (!active()) return false;
    if (location.href !== startUrl) {
      if (isAllowedRootToConvPromotion(startUrl, location.href)) {
        startUrl = location.href;
        currentConversationId = getConversationId(location.href);
      } else {
        syncConversationContextOnUrlChange();
        stop('Navigation detected; restart manually');
        return false;
      }
    }
    if (hasChallenge()) {
      stop('Verification challenge detected');
      return false;
    }
    if (performance.now() - startedAt >= MAX_RUNTIME_MS || proceededCount >= MAX_ACTIONS || approvedCount >= MAX_ACTIONS * 10) {
      stop('Session limit reached');
      return false;
    }
    return true;
  }

  // Idle focusin auto-typing intentionally removed in v7.3.7: never write into composer while user is idle.

  let lastUserEditAt = 0;

  function composerHasRawContent(el) {
    if (!el) return false;
    if (getEditorMentionCards(el).length > 0) return true;
    const raw = (el.textContent || el.innerText || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    return raw.length > 0;
  }

  function composerBusyWithUser(el) {
    if (isMentionMenuOpen()) return true;
    const target = el || findPromptEditor();
    if (target && composerHasRawContent(target)) return true;
    if (!isFixture && lastUserEditAt > 0 && (Date.now() - lastUserEditAt) < 15000) return true;
    return false;
  }

  function onUserInput(event) {
    if (event.isTrusted && event.composedPath().some(el => el.matches?.(EDITOR_SELECTOR + ', rich-textarea, [contenteditable], textarea, input'))) {
      if (!inserting) {
        lastUserEditAt = Date.now();
        stop('User editing; restart manually');
      }
    }
  }

  function onUserSubmitKey(event) {
    if (!event.isTrusted) return;
    const inEditor = event.composedPath().some(el => el.matches?.(EDITOR_SELECTOR + ', rich-textarea, [contenteditable], textarea, input'));
    if (inEditor && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape'].includes(event.key)) {
      if (!(event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && !document.querySelector('at-mentions-menu, at-mentions-menu-v2'))) {
        lastUserEditAt = Date.now();
        if (active()) {
          stop('User typing; restart manually');
          return;
        }
      }
    }
    if (active() || event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (document.querySelector('at-mentions-menu, at-mentions-menu-v2')) return;
    if (inEditor) {
      lastUserEditAt = 0;
      setTimeout(() => { if (!active() && window._geminiAutoPilotController === controller) resume('Auto-resumed after user prompt'); }, 250);
    }
  }

  function onUserSubmitClick(event) {
    if (active() || !event.isTrusted) return;
    if (event.composedPath().some(el => el.matches?.('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]'))) {
      lastUserEditAt = 0;
      setTimeout(() => { if (!active() && window._geminiAutoPilotController === controller) resume('Auto-resumed after user send'); }, 250);
    }
  }

  function resume(reason = 'Resumed') {
    if (window._geminiAutoPilotController !== controller) return false;
    window._geminiAutoPilot = true;
    startedAt = performance.now();
    startUrl = location.href;
    pending = null;
    candidate = null;
    clearInterval(window._geminiAutoPilotInterval);
    window._geminiAutoPilotInterval = setInterval(loop, isFixture ? 1000 : 450);
    const forceBtn = document.getElementById('gemini-autopilot-force');
    if (forceBtn) forceBtn.textContent = `▶ ${shortConn()}`;
    updateBadge();
    void loop();
    return true;
  }

  let stopEpoch = 0;
  function stop(reason, removeBadge = false) {
    stopEpoch++;
    window._geminiAutoPilot = false;
    clearInterval(window._geminiAutoPilotInterval);
    for (const [timer, resolve] of timers) { clearTimeout(timer); resolve?.(false); }
    timers.clear();
    pending = null;
    candidate = null;
    if (removeBadge) {
      document.removeEventListener('input', onUserInput, true);
      document.removeEventListener('keydown', onUserSubmitKey, true);
      document.removeEventListener('click', onUserSubmitClick, true);
      if (window._geminiMcpIconObserver) { window._geminiMcpIconObserver.disconnect(); window._geminiMcpIconObserver = null; }
      try { unifiedPopoverRefs?.cleanup?.(); } catch {}
      document.getElementById('gemini-autopilot-badge')?.remove();
      document.getElementById('gemini-autopilot-popover')?.remove();
      document.getElementById('glb-tm-shadow-host')?.remove();
      unifiedPopoverRefs = null;
      unifiedPopoverOpen = false;
    } else {
      const forceBtn = document.getElementById('gemini-autopilot-force');
      if (forceBtn) forceBtn.textContent = '▶ ON';
      updateBadge(reason);
    }
  }

  function shortConn() {
    const c = detectActiveConnector();
    if (/2\b/.test(c)) return 'N2';
    if (/Note/i.test(c)) return 'N10';
    if (/S22/i.test(c)) return 'S22';
    return 'N1';
  }

  var unifiedPopoverRefs = null;
  var unifiedPopoverOpen = false;

  document.getElementById('gemini-autopilot-badge')?.remove();
  document.getElementById('gemini-autopilot-popover')?.remove();
  document.getElementById('glb-tm-shadow-host')?.remove();
  const badge = document.createElement('div');
  badge.id = 'gemini-autopilot-badge';
  badge.setAttribute('role', 'button');
  badge.setAttribute('tabindex', '0');
  badge.setAttribute('aria-haspopup', 'dialog');
  badge.setAttribute('aria-expanded', 'false');
  badge.setAttribute('aria-label', 'Computer MCP Unified Control');
  const savedBadgePos = (() => {
    try { return JSON.parse(localStorage.getItem('_geminiAutoPilotBadgePos_v2') || 'null'); } catch { return null; }
  })();
  const initTop = Number.isFinite(savedBadgePos?.top)
    ? Math.max(8, Math.min(Math.max(8, window.innerHeight - 66), savedBadgePos.top))
    : Math.max(8, window.innerHeight - 132);
  const initRight = Number.isFinite(savedBadgePos?.right)
    ? Math.max(6, Math.min(Math.max(6, window.innerWidth - 62), savedBadgePos.right))
    : 8;
  badge.style.cssText = `position:fixed;top:${initTop}px;right:${initRight}px;z-index:999999;width:56px;min-height:58px;box-sizing:border-box;background:#EEF4FF;color:#1E3A8A;border:1px solid #BFDBFE;border-radius:13px;padding:5px 4px;font-family:system-ui,-apple-system,sans-serif;font-size:10.5px;font-weight:700;box-shadow:0 6px 16px rgba(15,23,42,0.16);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;cursor:pointer;user-select:none;touch-action:none;`;
  badge.title = 'Computer MCP Unified Control — Click to open Project/Safety/Steer/Undo panel, click ▶ button to Nudge, Shift+Click to Pause/Resume, drag to move';
  const topBadgeRow = document.createElement('div');
  topBadgeRow.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:3px;pointer-events:none;width:100%;';
  const modeDot = document.createElement('span');
  modeDot.id = 'gemini-autopilot-mode-dot';
  modeDot.style.cssText = 'width:6px;height:6px;border-radius:50%;background:#10B981;flex-shrink:0;pointer-events:none;';
  const pcIcon = document.createElement('img');
  pcIcon.id = 'gemini-autopilot-icon';
  pcIcon.alt = 'MCP node';
  pcIcon.src = /2\b/.test(detectActiveConnector()) ? MCP_N2_PNG_URI : MCP_N1_PNG_URI;
  pcIcon.style.cssText = 'width:13px;height:13px;object-fit:contain;border-radius:3px;flex-shrink:0;pointer-events:none;';
  const status = document.createElement('span');
  status.id = 'gemini-autopilot-status';
  status.textContent = 'AP';
  status.style.cssText = 'white-space:nowrap;letter-spacing:-0.02em;font-size:10px;line-height:1;';
  topBadgeRow.append(modeDot, pcIcon, status);
  const forceBtn = document.createElement('button');
  forceBtn.id = 'gemini-autopilot-force';
  forceBtn.type = 'button';
  forceBtn.setAttribute('aria-label', 'Approve or Nudge Auto-Pilot');
  forceBtn.textContent = `▶ ${shortConn()}`;
  forceBtn.style.cssText = 'background:#1D4ED8;color:#FFFFFF;border:1px solid #1E40AF;border-radius:7px;padding:3px 4px;width:46px;font-size:9.5px;font-weight:700;cursor:pointer;line-height:1.15;white-space:nowrap;text-align:center;text-shadow:0 1px 2px rgba(15,23,42,0.45);';
  let suppressNextBadgeClick = false;
  const triggerManualForceNudge = () => {
    if (!active()) resume('Resumed via force button');
    expandCollapsedToolDrawers(true);
    refreshReusedAllowButtons();
    if (findAllowTarget()) {
      void checkAllowButtons();
      return;
    }
    void forceProceed('Manual force button');
  };
  forceBtn.onclick = event => {
    event.stopPropagation();
    if (suppressNextBadgeClick) { suppressNextBadgeClick = false; return; }
    triggerManualForceNudge();
  };
  let dragState = null;
  badge.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const rect = badge.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTop: rect.top,
      startRight: Math.max(6, window.innerWidth - rect.right),
      moved: false
    };
    try { badge.setPointerCapture(event.pointerId); } catch {}
  });
  badge.addEventListener('pointermove', event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) > 4) {
      dragState.moved = true;
      badge.style.cursor = 'grabbing';
    }
    if (!dragState.moved) return;
    const rect = badge.getBoundingClientRect();
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const maxRight = Math.max(6, window.innerWidth - rect.width - 6);
    const nextTop = Math.max(8, Math.min(maxTop, Math.round(dragState.startTop + dy)));
    let nextRight = Math.max(6, Math.min(maxRight, Math.round(dragState.startRight - dx)));
    if (nextRight <= 14) nextRight = 8;
    badge.style.top = `${nextTop}px`;
    badge.style.right = `${nextRight}px`;
    positionUnifiedControlPopover();
  });
  const endBadgeDrag = event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const wasMoved = dragState.moved;
    dragState = null;
    badge.style.cursor = 'pointer';
    try { badge.releasePointerCapture(event.pointerId); } catch {}
    if (wasMoved) {
      suppressNextBadgeClick = true;
      setTimeout(() => { suppressNextBadgeClick = false; }, 160);
      try {
        localStorage.setItem('_geminiAutoPilotBadgePos_v2', JSON.stringify({
          top: parseInt(badge.style.top, 10) || 0,
          right: parseInt(badge.style.right, 10) || 8
        }));
      } catch {}
      positionUnifiedControlPopover();
    }
  };
  badge.addEventListener('pointerup', endBadgeDrag);
  badge.addEventListener('pointercancel', endBadgeDrag);
  badge.append(topBadgeRow, forceBtn);
  badge.onclick = event => {
    if (suppressNextBadgeClick) { suppressNextBadgeClick = false; return; }
    if (event?.shiftKey) {
      if (!active()) resume('Resumed via Shift+Click');
      else stop('Paused via Shift+Click', false);
      return;
    }
    toggleUnifiedControlPopover();
  };
  badge.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleUnifiedControlPopover();
    }
  });
  document.body.appendChild(badge);

  function updateBadge(reason) {
    const st = document.getElementById('gemini-autopilot-status');
    const fb = document.getElementById('gemini-autopilot-force');
    const bg = document.getElementById('gemini-autopilot-badge');
    const ic = document.getElementById('gemini-autopilot-icon');
    const isAct = active();
    if (ic) ic.src = /2\b/.test(detectActiveConnector()) ? MCP_N2_PNG_URI : MCP_N1_PNG_URI;
    if (fb) {
      fb.textContent = isAct ? `▶ ${shortConn()}` : '▶ ON';
      fb.style.background = isAct ? '#1D4ED8' : '#BE123C';
      fb.style.borderColor = isAct ? '#1E40AF' : '#9F1239';
      fb.style.color = '#FFFFFF';
    }
    let fullText = '';
    if (bg) {
      bg.style.background = isAct ? '#EEF4FF' : '#FFF1F2';
      bg.style.color = isAct ? '#1E3A8A' : '#9F1239';
      bg.style.borderColor = isAct ? '#BFDBFE' : '#FECDD3';
      const ns = lastBridgeState?.nextSchedule;
      const schedHint = ns && Number.isFinite(ns.inSec)
        ? ` · Next schedule "${ns.title || ns.id}" in ${ns.inSec < 60 ? ns.inSec + 's' : (ns.inSec < 3600 ? Math.ceil(ns.inSec / 60) + 'm' : (ns.inSec / 3600).toFixed(1) + 'h')}`
        : '';
      fullText = reason || `${isAct ? 'Active' : 'Paused'} (${approvedCount} approved, ${proceededCount} proceeded)${schedHint}`;
      bg.title = `Computer MCP (${fullText}) — Click to open controls, click ▶ to Nudge, Shift+Click to Pause/Resume, drag to move`;
    }
    if (st) {
      const ns = isAct ? lastBridgeState?.nextSchedule : null;
      if (!isAct) {
        st.textContent = '⏸';
      } else if (reason && /⏳|Job/i.test(reason)) {
        st.textContent = '⏳';
      } else if (ns && Number.isFinite(ns.inSec)) {
        st.textContent = ns.inSec < 60 ? `⏰${ns.inSec}s` : (ns.inSec < 3600 ? `⏰${Math.ceil(ns.inSec / 60)}m` : `⏰${Math.round(ns.inSec / 3600)}h`);
      } else {
        st.textContent = 'AP';
      }
    }
    syncUnifiedPopoverAutoPilotState(fullText);
  }

  function findAllowTarget() {
    expandCollapsedToolDrawers(false);
    refreshReusedAllowButtons();
    const buttons = queryAllDeep('button, [role="button"]');
    const nowTs = Date.now();
    let fallbackTarget = null;
    for (const btn of buttons) {
      if (clickedButtons.has(btn) || btn.hasAttribute('data-autopilot-clicked')) continue;
      const fastLabel = (btn.textContent || btn.getAttribute('aria-label') || '');
      if (fastLabel.length > 96) continue;
      const text = fastLabel.replace(/\s+/g, ' ').trim();
      const { isAlwaysAllow, matched } = isAllowButtonText(text);
      if (!matched) continue;
      if (isAlwaysAllow && !preferAlwaysAllow) continue;
      if (isMenuOrToolbarTrigger(btn) || !enabled(btn)) continue;
      const card = getConfirmationCard(btn);
      if (!card || !visible(card)) continue;
      const approvedUntil = Number(card.getAttribute('data-autopilot-approved-until') || 0);
      if (approvedUntil > nowTs) continue;
      if (isAlwaysAllow && preferAlwaysAllow) return { btn, card, isAlwaysAllow: true };
      if (!fallbackTarget) fallbackTarget = { btn, card, isAlwaysAllow: false };
    }
    return fallbackTarget;
  }

  function queryAllDeep(selector, root = document) {
    const results = [];
    const seen = new Set();
    for (const scope of collectAllRoots(root)) {
      for (const match of scope.querySelectorAll?.(selector) || []) {
        if (!seen.has(match)) {
          seen.add(match);
          results.push(match);
        }
      }
    }
    return results;
  }

  function isAllowButtonText(text) {
    const clean = (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!clean || /cancel|deny|reject|block|decline|stop|delete|remove|hủy|từ chối|chặn/i.test(clean)) {
      return { isAlwaysAllow: false, isOnceAllow: false, matched: false };
    }
    const isAlwaysAllow = /^(always allow(?:\b.*)?|allow always|allow for this (?:chat|session)|luôn cho phép(?:\b.*)?)$/i.test(clean);
    const isOnceAllow = /^(allow|allow once|yes,?\s*allow|confirm|approve|allow access|run tool|run action|cho phép|cho phép một lần|xác nhận|chấp nhận)$/i.test(clean);
    return { isAlwaysAllow, isOnceAllow, matched: isAlwaysAllow || isOnceAllow };
  }

  function getConfirmationCard(btn) {
    return btn.closest('[role="dialog"], dialog, .confirmation-card, .tool-card, [data-test-id*="confirm"], [data-test-id*="approval"]') || btn.parentElement;
  }

  function cardSignature(card) {
    return (card?.innerText || card?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  let lastAutoExpandAt = 0;
  let lastAutoScrollAt = 0;
  const bootWallMs = Date.now();
  let lastDomProgressAt = Date.now();
  let lastObservedRespText = '';
  let lastStallSyncAt = 0;

  function refreshReusedAllowButtons() {
    const nowTs = Date.now();
    for (const btn of queryAllDeep('button[data-autopilot-clicked="true"], [role="button"][data-autopilot-clicked="true"]')) {
      if (!enabled(btn)) {
        btn.setAttribute('data-autopilot-was-disabled', 'true');
        continue;
      }
      const card = getConfirmationCard(btn);
      const approvedUntil = Number(card?.getAttribute('data-autopilot-approved-until') || 0);
      if (approvedUntil > nowTs) continue;
      const prevSig = btn.getAttribute('data-autopilot-clicked-sig') || '';
      const currSig = cardSignature(card);
      const wasDisabled = btn.getAttribute('data-autopilot-was-disabled') === 'true';
      if (wasDisabled || (prevSig && currSig && prevSig !== currSig)) {
        clickedButtons.delete(btn);
        btn.removeAttribute('data-autopilot-clicked');
        btn.removeAttribute('data-autopilot-clicked-sig');
        btn.removeAttribute('data-autopilot-was-disabled');
      }
    }
  }

  function isMenuOrToolbarTrigger(el) {
    if (!el || typeof el.matches !== 'function') return true;
    if (el.hasAttribute('aria-haspopup')) return true;
    if (el.classList?.contains('mat-mdc-menu-trigger') || el.classList?.contains('mat-menu-trigger')) return true;
    if (el.closest('header, nav, [role="banner"], [role="navigation"], [role="toolbar"], [role="menu"], [role="listbox"], rich-textarea, .input-area, .chat-input, model-switcher')) {
      return true;
    }
    return false;
  }

  function expandCollapsedToolDrawers(force = false) {
    const nowTs = Date.now();
    if (!force && lastAutoExpandAt > 0 && nowTs - lastAutoExpandAt < 500) return false;
    lastAutoExpandAt = nowTs;
    const lastResp = latestResponse();
    if (!lastResp) return false;
    let expandedAny = false;

    // Strictly inspect only unclicked Allow/Always-allow buttons inside the latest model-response
    const respButtons = queryAllDeep('button, [role="button"]', lastResp);
    for (const btn of respButtons) {
      if (clickedButtons.has(btn) || btn.hasAttribute('data-autopilot-clicked')) continue;
      const label = btn.textContent || btn.getAttribute('aria-label') || '';
      if (label.length > 96 || !isAllowButtonText(label).matched) continue;
      if (isMenuOrToolbarTrigger(btn)) continue;
      if (!visible(btn)) {
        let cur = btn.parentElement || (btn.getRootNode?.() instanceof ShadowRoot ? btn.getRootNode().host : null);
        let depth = 0;
        while (cur && cur !== lastResp && lastResp.contains(cur) && depth < 6) {
          depth++;
          if (cur.tagName === 'DETAILS' && !cur.open) {
            cur.open = true;
            expandedAny = true;
          }
          const directHeaders = [...(cur.children || [])].filter(
            ch =>
              !ch.contains(btn) &&
              (ch.tagName === 'MAT-EXPANSION-PANEL-HEADER' || ch.getAttribute?.('aria-expanded') === 'false') &&
              !isMenuOrToolbarTrigger(ch)
          );
          for (const collapsedHeader of directHeaders) {
            if (
              collapsedHeader.getAttribute?.('aria-expanded') === 'false' &&
              visible(collapsedHeader) &&
              !collapsedHeader.hasAttribute('data-autopilot-expanded-once')
            ) {
              collapsedHeader.setAttribute('data-autopilot-expanded-once', 'true');
              triggerClick(collapsedHeader);
              expandedAny = true;
            }
          }
          const rootNode = cur.getRootNode?.();
          cur = cur.parentElement || (rootNode instanceof ShadowRoot ? rootNode.host : null);
        }
      } else if (!isFixture) {
        const rect = btn.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > (window.innerHeight || 800)) {
          try { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
        }
      }
    }
    return expandedAny;
  }

  async function checkAllowButtons() {
    if (!autoApprove || pending) return false;
    const initial = findAllowTarget();
    if (!initial) return false;
    const waitMs = nextApprovalDelayMs();
    const reservation = { type: 'allow', card: initial.card, waitMs };
    pending = reservation;
    try {
      if (!await delay(waitMs)) return false;
      if (!guard() || pending !== reservation) return false;
      const target = findAllowTarget() || (enabled(initial.btn) ? initial : null);
      if (!target) return false;
      const sig = cardSignature(target.card);
      clickedButtons.add(target.btn);
      target.btn.setAttribute('data-autopilot-clicked', 'true');
      target.btn.setAttribute('data-autopilot-clicked-sig', sig);
      if (target.card && !target.card.matches?.(RESPONSE_SELECTOR + ', main, body')) {
        target.card.setAttribute('data-autopilot-approved', 'true');
        target.card.setAttribute('data-autopilot-approved-until', String(Date.now() + 1800));
        for (const sib of target.card.querySelectorAll?.('button, [role="button"]') || []) {
          const sibLabel = sib.innerText || sib.textContent || sib.getAttribute('aria-label') || '';
          if (isAllowButtonText(sibLabel).matched) {
            clickedButtons.add(sib);
            sib.setAttribute('data-autopilot-clicked', 'true');
            sib.setAttribute('data-autopilot-clicked-sig', sig);
          }
        }
      }
      try { target.btn.scrollIntoView?.({ block: 'nearest', behavior: 'instant' }); } catch {}
      triggerClick(target.btn);
      lastApprovalAt = performance.now();
      lastDomProgressAt = Date.now();
      approvedCount++;
      updateBadge();
      return true;
    } finally {
      if (pending === reservation) pending = null;
    }
  }

  function escapeRegExpStr(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function getComposerChipBarCards(editor) {
    if (!editor) return [];
    const composer = editor.closest?.('rich-textarea, input-container, .input-area, .input-area-container, .text-input-field, .chat-input-container');
    if (!composer || composer === document.body) return [];
    const candidates = [...composer.querySelectorAll(CHIP_SELECTOR + ', button, [role="button"], span[class*="chip" i], div[class*="chip" i]')];
    const out = [];
    for (const node of candidates) {
      if (editor.contains(node) || node.contains(editor)) continue;
      if (node.closest?.(AUXILIARY_SELECTOR + ', model-switcher, [class*="model" i]')) continue;
      const clean = (node.textContent || '').replace(/[\u200B-\u200D\uFEFF×✕]/g, '').replace(/\bremove\b/gi, '').replace(/\s+/g, ' ').trim();
      if (CONNECTOR_PATTERN.test(clean)) {
        out.push(node);
      }
    }
    return out.filter(node => !out.some(other => other !== node && other.contains(node)));
  }

  function getEditorMentionCards(el) {
    if (!el || el.matches?.('textarea, input')) return [];
    const inside = [...el.querySelectorAll('*')].filter(node =>
      isEditorMentionCard(node) || node.getAttribute?.('data-mcp-verified-card') === 'true'
    );
    const topInside = inside.filter(node => !inside.some(other => other !== node && other.contains(node)));
    const barCards = getComposerChipBarCards(el);
    return [...barCards, ...topInside];
  }

  function hasMention(el, targetConnector = 'Local MCP') {
    if (!el) return false;
    const targetNorm = normalizeConnectorLabel(canonicalConnectorLabel(targetConnector));
    if (!targetNorm) return false;
    if (el.matches?.('textarea, input')) {
      CONNECTOR_GLOBAL_PATTERN.lastIndex = 0;
      let m;
      while ((m = CONNECTOR_GLOBAL_PATTERN.exec(el.value)) !== null) {
        if (normalizeConnectorLabel(canonicalConnectorLabel(m[1])) === targetNorm) return true;
      }
      return false;
    }
    return getEditorMentionCards(el).some(node => {
      const clean = (node.textContent || '').replace(/[\u200B-\u200D\uFEFF×✕]/g, '').replace(/\bremove\b/gi, '');
      return normalizeConnectorLabel(canonicalConnectorLabel(clean)) === targetNorm;
    });
  }

  function cleanupEditorMentions(editor) {
    if (!editor || editor.matches?.('textarea, input')) return;
    const wasInserting = inserting;
    inserting = true;
    try {
      // 1. Remove fake non-card <strong>/<b>/@Local MCP tags (not verified from menu click & not real Quill chips)
      for (const node of [...editor.querySelectorAll('strong, b')]) {
        if (node.getAttribute('data-mcp-verified-card') === 'true') continue;
        if (isEditorMentionCard(node) || node.closest?.('[contenteditable="false"], ' + CHIP_SELECTOR)) continue;
        const clean = (node.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
        if (CONNECTOR_PATTERN.test(clean)) {
          const next = node.nextSibling;
          if (next && next.nodeType === Node.TEXT_NODE && /^[ \u00A0\u200B]+$/.test(next.textContent || '')) {
            next.remove();
          }
          node.remove();
        }
      }
      // 2. Deduplicate real mention cards: strictly at most ONE selected card per connector!
      const seenCards = new Set();
      for (const card of getEditorMentionCards(editor)) {
        const clean = (card.textContent || '').replace(/[\u200B-\u200D\uFEFF×✕]/g, '').replace(/\bremove\b/gi, '');
        const norm = normalizeConnectorLabel(canonicalConnectorLabel(clean));
        if (!norm) continue;
        if (seenCards.has(norm)) {
          if (editor.contains(card)) {
            const next = card.nextSibling;
            if (next && next.nodeType === Node.TEXT_NODE && /^\s+$/.test(next.textContent || '')) {
              next.textContent = '';
            }
            card.remove();
          }
        } else {
          seenCards.add(norm);
        }
      }
      // 3. Scrub ALL plain-text '@Local MCP', '@ Local MCP', '@Local MCP 2', '@S22 MCP', '@Note MCP', or trailing '@Local...' in raw TEXT_NODEs
      const plainMentionRe = /(?<=^|[\s\u00A0])@\s*(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP|remote-workspace-bridge(?:\s*\d+)?)\b[ \t\u00A0]*/gi;
      const partialTrailingRe = /(?<=^|[\s\u00A0])@\s*(?:Local(?:\s*MCP)?|Note(?:\s*MCP)?|S22(?:\s*MCP)?)?[ \t\u00A0]*$/i;
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      let tn;
      while ((tn = walker.nextNode()) !== null) {
        const parent = tn.parentElement;
        if (parent && (parent.getAttribute('data-mcp-verified-card') === 'true' || isEditorMentionCard(parent) || parent.closest?.('[data-mcp-verified-card="true"], [contenteditable="false"], ' + CHIP_SELECTOR + ', ' + AUXILIARY_SELECTOR))) {
          continue;
        }
        textNodes.push(tn);
      }
      const hasCardsNow = getEditorMentionCards(editor).length > 0;
      for (const node of textNodes) {
        const orig = node.textContent || '';
        let cleaned = orig
          .replace(plainMentionRe, '')
          .replace(partialTrailingRe, '')
          .replace(/[ \t\u00A0]{2,}/g, ' ');
        if (!hasCardsNow && /^[ \t\u00A0\u200B]*$/.test(cleaned)) {
          cleaned = '';
        }
        if (cleaned !== orig) {
          node.textContent = cleaned;
        }
      }
      if (!hasCardsNow && !editorText(editor, false)) {
        const block = editor.querySelector('p') || editor;
        for (const ch of [...block.childNodes]) {
          if (ch.nodeType === Node.TEXT_NODE && !(ch.textContent || '').trim()) ch.remove();
        }
        if (block !== editor && !block.childNodes.length) {
          block.appendChild(document.createElement('br'));
        }
      }
    } finally {
      inserting = wasInserting;
    }
  }

  function isMentionMenuOpen() {
    const menus = document.querySelectorAll('at-mentions-menu, at-mentions-menu-v2, .ql-mention-list-container, .cdk-overlay-container [role="listbox"], .cdk-overlay-container [role="menu"]');
    return [...menus].some(visible);
  }

  function closeMentionMenuIfOpen(editor) {
    if (!isMentionMenuOpen()) return;
    try {
      const escOpts = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true };
      (document.activeElement || editor || document.body)?.dispatchEvent(new KeyboardEvent('keydown', escOpts));
      (document.activeElement || editor || document.body)?.dispatchEvent(new KeyboardEvent('keyup', escOpts));
    } catch {}
  }

  function findMentionOption(editor, targetConnector = 'Local MCP') {
    const targetNorm = normalizeConnectorLabel(canonicalConnectorLabel(targetConnector));
    if (!targetNorm) return null;
    const boundedTitleRe = new RegExp('^' + escapeRegExpStr(targetNorm) + '(?!\\s*\\d)(?:\\b|\\s|$)', 'i');
    const containers = document.querySelectorAll(
      'at-mentions-menu [role="option"], at-mentions-menu [role="menuitem"], at-mentions-menu mat-option, at-mentions-menu button, at-mentions-menu li, ' +
      'at-mentions-menu-v2 [role="option"], at-mentions-menu-v2 [role="menuitem"], at-mentions-menu-v2 mat-option, at-mentions-menu-v2 button, at-mentions-menu-v2 li, ' +
      '.ql-mention-list-container [role="option"], .ql-mention-list-container li, ' +
      '.cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container mat-option, .cdk-overlay-container button, .cdk-overlay-container li'
    );

    let fallbackMatch = null;
    for (const item of containers) {
      if (!visible(item) || editor?.contains(item)) continue;
      const rect = item.getBoundingClientRect();
      if (rect.height < 8 || rect.height > 160) continue;

      const leaves = [item, ...item.querySelectorAll('span, div, strong, b, p')];
      for (const leaf of leaves) {
        if (leaf !== item && leaf.children && leaf.children.length > 0) continue;
        const leafNorm = normalizeConnectorLabel(leaf.textContent);
        if (leafNorm === targetNorm) {
          return item;
        }
      }

      const ariaNorm = normalizeConnectorLabel(item.getAttribute('aria-label') || '');
      const rowNorm = normalizeConnectorLabel(item.textContent || '');
      if (ariaNorm === targetNorm || rowNorm === targetNorm) {
        return item;
      }
      if (!fallbackMatch && (boundedTitleRe.test(ariaNorm) || boundedTitleRe.test(rowNorm))) {
        fallbackMatch = item;
      }
    }

    if (!fallbackMatch) {
      for (const el of document.querySelectorAll('at-mentions-menu *, at-mentions-menu-v2 *, .cdk-overlay-container div, .cdk-overlay-container span')) {
        if (!visible(el) || editor?.contains(el)) continue;
        if ([...(el.children || [])].some(c => normalizeConnectorLabel(c.textContent) === targetNorm)) continue;
        if (normalizeConnectorLabel(el.textContent) === targetNorm) {
          const rect = el.getBoundingClientRect();
          if (rect.height >= 8 && rect.height <= 140) {
            return el.closest('[role="option"], [role="menuitem"], mat-option, button, li') || el.parentElement || el;
          }
        }
      }
    }
    return fallbackMatch;
  }

  function placeCaretAfterExistingCards(editor) {
    const sel = editor.getRootNode().getSelection?.() || window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    const rawInline = [...editor.querySelectorAll('*')].filter(n =>
      isEditorMentionCard(n) || n.getAttribute?.('data-mcp-verified-card') === 'true'
    );
    const inlineCards = rawInline.filter(n => !rawInline.some(other => other !== n && other.contains(n)));
    if (inlineCards.length > 0) {
      const lastCard = inlineCards[inlineCards.length - 1];
      if (!lastCard.nextSibling || lastCard.nextSibling.nodeType !== Node.TEXT_NODE) {
        lastCard.after(document.createTextNode('\u00A0'));
      } else if (/^[ \t\u00A0]*$/.test(lastCard.nextSibling.textContent || '')) {
        lastCard.nextSibling.textContent = '\u00A0';
      } else {
        lastCard.nextSibling.textContent = '\u00A0 ' + (lastCard.nextSibling.textContent || '').replace(/^[ \t\u00A0]+/, '');
      }
      range.setStart(lastCard.nextSibling, 1);
      range.collapse(true);
    } else {
      const block = editor.querySelector('p') || editor;
      const existingBody = editorText(editor, false);
      if (!existingBody) {
        for (const ch of [...block.childNodes]) {
          if (ch.nodeType === Node.TEXT_NODE) ch.remove();
        }
        range.selectNodeContents(block);
        range.collapse(true);
      } else if (block.firstChild) {
        if (block.firstChild.nodeType === Node.TEXT_NODE) {
          block.firstChild.textContent = ' ' + (block.firstChild.textContent || '').replace(/^[ \t\u00A0]+/, '');
          range.setStart(block.firstChild, 0);
        } else {
          const lead = document.createTextNode(' ');
          block.insertBefore(lead, block.firstChild);
          range.setStart(lead, 0);
        }
        range.collapse(true);
      } else {
        range.selectNodeContents(block);
        range.collapse(true);
      }
    }
    try {
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    } catch {}
  }

  function insertEditorChars(editor, textStr) {
    let ok = false;
    try {
      ok = Boolean(document.execCommand('insertText', false, textStr));
    } catch { ok = false; }
    if (!ok) {
      const sel = editor.getRootNode().getSelection?.() || window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0);
        const tn = document.createTextNode(textStr);
        r.insertNode(tn);
        r.setStartAfter(tn);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        const block = editor.querySelector('p:last-of-type') || editor;
        block.append(document.createTextNode(textStr));
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: textStr }));
    }
  }

  function markNewlySelectedCard(editor, preElements, connectorLabel) {
    if (!editor) return;
    const targetNorm = normalizeConnectorLabel(connectorLabel);
    for (const el of editor.querySelectorAll('*')) {
      if (preElements.has(el)) continue;
      if (el.children && el.children.length > 0 && ![...el.children].every(c => c.tagName === 'IMG' || c.tagName === 'SVG')) continue;
      const clean = (el.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
      if (normalizeConnectorLabel(canonicalConnectorLabel(clean)) === targetNorm) {
        const cardHost = el.closest?.('[contenteditable="false"], ' + CHIP_SELECTOR) || el;
        cardHost.setAttribute('data-mcp-verified-card', 'true');
      }
    }
  }

  let mentionLockPromise = null;

  async function ensureSingleMcpMention(editor, targetConnector = 'Local MCP') {
    const connectorLabel = canonicalConnectorLabel(targetConnector) || 'Local MCP';
    const isEditableHost = editor && (editor.isContentEditable || editor.hasAttribute?.('contenteditable')) && !editor.matches?.('textarea, input');
    if (!isEditableHost || !editor.classList?.contains('ql-editor') || config.useMcpMention === false) return editor;

    cleanupEditorMentions(editor);
    if (hasMention(editor, connectorLabel)) return editor;

    const entryStopEpoch = stopEpoch;
    let selectedCard = false;
    try {
      const preElements = new Set(editor.querySelectorAll('*'));

      // Step 1: Focus & insert '@' alone to open Gemini's @-mentions popup cleanly
      inserting = true;
      try {
        try { editor.focus({ preventScroll: true }); } catch { try { editor.focus(); } catch {} }
        placeCaretAfterExistingCards(editor);
        try {
          editor.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', keyCode: 50, which: 50, shiftKey: true, bubbles: true, cancelable: true, composed: true }));
        } catch {}
        insertEditorChars(editor, '@');
        try {
          editor.dispatchEvent(new KeyboardEvent('keyup', { key: '@', code: 'Digit2', keyCode: 50, which: 50, shiftKey: true, bubbles: true, composed: true }));
        } catch {}
      } finally {
        inserting = false;
      }

      // Step 2: Poll up to 360ms for '@' popup & check if target card option is already visible
      let option = null;
      for (let i = 0; i < 6; i++) {
        await delay(60, true);
        if (stopEpoch !== entryStopEpoch) return editor;
        patchMcpConnectorIcons();
        editor = findPromptEditor() || editor;
        option = findMentionOption(editor, connectorLabel);
        if (option) break;
      }

      // Step 3: ONLY type filter characters if the '@' autocomplete menu is ACTUALLY OPEN! Never dump plain 'Local MCP' text when menu didn't open!
      if (!option && stopEpoch === entryStopEpoch && isMentionMenuOpen()) {
        const firstWord = connectorLabel.split(/\s+/)[0];
        inserting = true;
        try { insertEditorChars(editor, firstWord); } finally { inserting = false; }
        for (let i = 0; i < 6; i++) {
          await delay(55, true);
          if (stopEpoch !== entryStopEpoch) return editor;
          patchMcpConnectorIcons();
          editor = findPromptEditor() || editor;
          option = findMentionOption(editor, connectorLabel);
          if (option) break;
        }
        // Only type remaining suffix (e.g. ' MCP 2') if still not visible after first word
        if (!option && stopEpoch === entryStopEpoch && isMentionMenuOpen() && connectorLabel.length > firstWord.length) {
          const rest = connectorLabel.slice(firstWord.length);
          inserting = true;
          try { insertEditorChars(editor, rest); } finally { inserting = false; }
          for (let i = 0; i < 6; i++) {
            await delay(55, true);
            patchMcpConnectorIcons();
            editor = findPromptEditor() || editor;
            option = findMentionOption(editor, connectorLabel);
            if (option) break;
          }
        }
      }

      // Step 4: Click the real popup card option & verify the selected card was inserted
      if (option) {
        inserting = true;
        try { triggerClick(option); } finally { inserting = false; }
        for (let i = 0; i < 7; i++) {
          await delay(50, true);
          editor = findPromptEditor() || editor;
          markNewlySelectedCard(editor, preElements, connectorLabel);
          if (hasMention(editor, connectorLabel)) {
            selectedCard = true;
            break;
          }
        }
        if (!selectedCard && visible(option)) {
          inserting = true;
          try {
            const enterEv = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
            option.dispatchEvent(new KeyboardEvent('keydown', enterEv));
            editor.dispatchEvent(new KeyboardEvent('keydown', enterEv));
            option.click?.();
          } finally {
            inserting = false;
          }
          await delay(120, true);
          editor = findPromptEditor() || editor;
          markNewlySelectedCard(editor, preElements, connectorLabel);
          selectedCard = hasMention(editor, connectorLabel);
        }
      }

      // Offline fixture-only fallback (NEVER on live gemini.google.com!)
      if (!selectedCard && isFixture) {
        inserting = true;
        try {
          cleanupEditorMentions(editor);
          const block = editor.querySelector('p:last-of-type') || editor;
          const chip = document.createElement('span');
          chip.className = 'ql-mention';
          chip.setAttribute('data-mention', connectorLabel);
          chip.setAttribute('contenteditable', 'false');
          chip.textContent = '@' + connectorLabel;
          block.append(chip, document.createTextNode(' '));
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: '@' + connectorLabel + ' ' }));
          selectedCard = true;
        } finally {
          inserting = false;
        }
      }
    } finally {
      editor = findPromptEditor() || editor;
      if (!selectedCard && editor && !editor.matches?.('textarea, input')) {
        const wasIns = inserting;
        inserting = true;
        try {
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
          let tn;
          while ((tn = walker.nextNode()) !== null) {
            const p = tn.parentElement;
            if (p && (isEditorMentionCard(p) || p.closest?.('[data-mcp-verified-card="true"], [contenteditable="false"], ' + CHIP_SELECTOR))) continue;
            const orig = tn.textContent || '';
            const next = orig
              .replace(/(?<=^|[\s\u00A0])@(?:Local(?:\s*MCP(?:\s*\d+)?)?|Note(?:\s*MCP)?|S22(?:\s*MCP)?)?(?=$|[\s\u00A0])/gi, '')
              .replace(/(?<=^|[\s\u00A0])(?:Local\s*MCP(?:\s*\d+)?|Note\s*MCP|S22\s*MCP)(?=$|[\s\u00A0])/gi, '');
            if (next !== orig) tn.textContent = next;
          }
        } finally {
          inserting = wasIns;
        }
      }
      closeMentionMenuIfOpen(editor);
      cleanupEditorMentions(editor);
    }

    return findPromptEditor() || editor;
  }

  async function ensureMcpMentions(editor, targetConnectors = ['Local MCP']) {
    if (mentionLockPromise) {
      try { await mentionLockPromise; } catch {}
      editor = findPromptEditor() || editor;
    }
    const rawList = Array.isArray(targetConnectors) ? targetConnectors : detectActiveConnectors(targetConnectors);
    const list = dedupeConnectorList(rawList);
    const run = (async () => {
      cleanupEditorMentions(editor);
      for (const conn of list) {
        editor = findPromptEditor() || editor;
        if (!editor) return null;
        if (hasMention(editor, conn)) continue;
        editor = await ensureSingleMcpMention(editor, conn);
        if (!editor) return null;
      }
      cleanupEditorMentions(editor);
      return findPromptEditor() || editor;
    })();
    mentionLockPromise = run;
    try {
      return await run;
    } finally {
      if (mentionLockPromise === run) mentionLockPromise = null;
    }
  }

  function insertProceed(editor, replyText = 'Proceed') {
    if (!enabled(editor) || editorText(editor)) return false;
    inserting = true;
    try {
      editor.focus();
      if (editor.matches?.('textarea, input')) {
        const proto = editor.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(editor, replyText);
        else editor.value = replyText;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: replyText }));
        const current = findPromptEditor() || editor;
        return editorText(current) === replyText;
      }
      const mentions = getEditorMentionCards(editor);
      const lastMention = mentions[mentions.length - 1];
      const text = lastMention ? ' ' + replyText : replyText;
      const beforeEv = new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: text });
      if (!editor.dispatchEvent(beforeEv)) return false;
      const normPromptCmp = s => String(s || '').replace(/[\s\u00A0]+/g, ' ').trim();
      const targetNorm = normPromptCmp(replyText);
      if (lastMention) {
        let insertedAfterMention = false;
        try {
          const sel = editor.getRootNode().getSelection?.() || window.getSelection();
          const range = document.createRange();
          range.setStartAfter(lastMention);
          range.collapse(true);
          if (sel) { sel.removeAllRanges(); sel.addRange(range); }
          insertedAfterMention = Boolean(document.execCommand('insertText', false, text));
        } catch { insertedAfterMention = false; }
        if (!insertedAfterMention && !normPromptCmp(editorText(editor))) {
          lastMention.after(document.createTextNode(text));
        }
      } else {
        const block = editor.querySelector('p:last-of-type') || editor;
        let inserted = false;
        try {
          const sel = editor.getRootNode().getSelection?.() || window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(block);
          range.collapse(false);
          if (sel) { sel.removeAllRanges(); sel.addRange(range); }
          inserted = Boolean(document.execCommand('insertText', false, text));
        } catch { inserted = false; }
        if (!inserted && !normPromptCmp(editorText(editor))) {
          block.append(document.createTextNode(text));
        }
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      const current = findPromptEditor() || editor;
      return normPromptCmp(editorText(current)) === targetNorm;
    } finally {
      inserting = false;
    }
  }

  function reservationStillMatchesTab(reservation) {
    if (!reservation || !reservation.conversationId) return true;
    const liveConv = getConversationId(location.href);
    if (liveConv === reservation.conversationId) return true;
    if (reservation.conversationId === 'root' && liveConv && liveConv !== 'root' && isAllowedRootToConvPromotion(reservation.startHref || startUrl, location.href)) {
      reservation.conversationId = liveConv;
      return true;
    }
    return false;
  }

  async function sendProceedReply(reservation) {
    try {
      const sendStartedWall = Date.now();
      const targetReply = reservation.replyText || 'Proceed';
      const waitMs = Number.isFinite(reservation.waitMs) ? reservation.waitMs : nextActionDelayMs();
      if (!await delay(waitMs)) return false;
      if (reservation.automated && !isEstablishedConversationTab()) return false;
      if (!reservationStillMatchesTab(reservation) || !guard() || pending !== reservation || generating()) return false;
      if (reservation.node && !reservation.forced && hasNewerUser(reservation.node)) return false;
      let editor = findPromptEditor();
      if (!editor) {
        updateBadge('Waiting for chat prompt editor');
        return false;
      }
      if (reservation.automated ? composerBusyWithUser(editor) : Boolean(editorText(editor))) return false;
      if (lastUserEditAt >= sendStartedWall || isMentionMenuOpen()) return false;
      const targetConnectors = reservation.connectorNames || detectActiveConnectors(reservation.connectorName);
      editor = await ensureMcpMentions(editor, targetConnectors);
      if (!reservationStillMatchesTab(reservation) || !guard() || pending !== reservation || generating()) return false;
      if (reservation.node && !reservation.forced && hasNewerUser(reservation.node)) return false;
      editor = findPromptEditor() || editor;
      if (!editor) {
        updateBadge('Waiting for chat prompt editor');
        return false;
      }
      if (lastUserEditAt >= sendStartedWall || isMentionMenuOpen() || editorText(editor)) return false;
      if (!insertProceed(editor, targetReply)) return false;
      if (!await delay(300)) return false;
      if (!reservationStillMatchesTab(reservation) || !guard() || pending !== reservation || generating()) return false;
      if (lastUserEditAt >= sendStartedWall || isMentionMenuOpen()) return false;
      if (reservation.node && !reservation.forced && hasNewerUser(reservation.node)) return false;
      editor = findPromptEditor() || editor;
      const composerRoot = editor?.closest?.(COMPOSER_SELECTOR) || editor?.parentElement || document;
      let sendBtns = [...(composerRoot.querySelectorAll?.('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]') || [])].filter(enabled);
      if (!sendBtns.length) {
        sendBtns = [...document.querySelectorAll('button[aria-label*="Send" i], button[aria-label*="Submit" i], button.send-button, [data-test-id="send-button"]')].filter(enabled);
      }
      const sendBtn = sendBtns[sendBtns.length - 1];
      if (!sendBtn) {
        updateBadge('Send button missing');
        return false;
      }
      const prevUserTurns = document.querySelectorAll(USER_SELECTOR).length;
      triggerClick(sendBtn);
      await delay(350);
      editor = findPromptEditor() || editor;
      let nowUserTurns = document.querySelectorAll(USER_SELECTOR).length;
      let confirmed = nowUserTurns > prevUserTurns || !editorText(editor) || generating();
      if (!confirmed && !isFixture) {
        try {
          const enterOpts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
          editor?.dispatchEvent(new KeyboardEvent('keydown', enterOpts));
          editor?.dispatchEvent(new KeyboardEvent('keyup', enterOpts));
        } catch {}
        if (enabled(sendBtn)) triggerClick(sendBtn);
        for (let retry = 0; retry < 4 && !confirmed; retry++) {
          if (!await delay(400)) break;
          editor = findPromptEditor() || editor;
          nowUserTurns = document.querySelectorAll(USER_SELECTOR).length;
          confirmed = nowUserTurns > prevUserTurns || !editorText(editor) || generating();
        }
      }
      if (!confirmed) {
        if (isFixture) stop('Submission unconfirmed');
        return false;
      }
      if (reservation.node) processedResponses.add(reservation.node);
      if (reservation.text) processedTexts.add(reservation.text);
      if (reservation.blankThinking) consecutiveBlankThinking++;
      lastProceedAt = performance.now();
      proceededCount++;
      updateBadge();
      return true;
    } finally {
      if (pending === reservation) pending = null;
    }
  }

  const BLANK_THINKING_RELOAD_STORAGE_KEY = '_mcp_blank_thinking_reload_v1';
  const BLANK_THINKING_RELOAD_COOLDOWN_MS = 180000;
  const RESPONSE_BODY_REVEAL_SELECTOR = 'message-content, structured-content-container, .markdown-main-panel, .markdown, .model-response-text, .response-container-content, [class*="response-content"]';

  function clearBlankThinkingBanner(responseEl) {
    if (!responseEl) return false;
    let removed = false;
    try {
      const banners = responseEl.querySelectorAll?.('.mcp-blank-thinking-banner') || [];
      for (const b of banners) {
        b.remove?.();
        removed = true;
      }
      blankThinkingBannerNodes.delete(responseEl);
    } catch {}
    return removed;
  }

  function hasMeaningfulBodyInNode(node) {
    if (!node) return false;
    const excludeSel = THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], [class*="tool-call"], response-footer, .response-footer, message-actions, .message-actions, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token, .mcp-blank-thinking-banner, button';
    const text = extractTextWithoutElements(node, excludeSel)
      .split(/\r?\n/)
      .map(s => s.replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
      .filter(s => s && !BLANK_THINKING_CHROME_RE.test(s))
      .join(' ')
      .replace(/^[\s.,:;!?•\-–—]+$/, '')
      .trim();
    if (text.length > 0) return true;
    const mediaOrCode = node.querySelectorAll?.('pre, table, video, audio, .mcp-inline-media-card, img') || [];
    for (const m of mediaOrCode) {
      if (m.closest?.(THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], .mcp-blank-thinking-banner')) continue;
      if (m.tagName === 'IMG') {
        if (m.hasAttribute?.('data-mcp-icon-patched')) continue;
        const src = m.currentSrc || m.getAttribute?.('src') || '';
        if (!src || src.startsWith('data:image/svg') || src.includes('gstatic.com')) continue;
      }
      return true;
    }
    return false;
  }

  function isElementVisuallyHidden(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') return true;
    const st = el.style || {};
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.height === '0px' || st.maxHeight === '0px') return true;
    try {
      const cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || cs.height === '0px' || cs.maxHeight === '0px')) return true;
    } catch {}
    return false;
  }

  function unhideElementChain(el, stopAt) {
    let changed = false;
    let cur = el;
    let depth = 0;
    while (cur && depth < 6) {
      depth++;
      if (cur.nodeType === Node.ELEMENT_NODE) {
        if (cur.hasAttribute?.('hidden')) { cur.removeAttribute('hidden'); changed = true; }
        if (cur.getAttribute?.('aria-hidden') === 'true') { cur.removeAttribute('aria-hidden'); changed = true; }
        if (cur.tagName === 'DETAILS' && !cur.open) { cur.open = true; changed = true; }
        if (cur.style) {
          if (cur.style.display === 'none') { cur.style.display = ''; changed = true; }
          if (cur.style.visibility === 'hidden') { cur.style.visibility = ''; changed = true; }
          if (cur.style.opacity === '0') { cur.style.opacity = ''; changed = true; }
          if (cur.style.height === '0px' || cur.style.maxHeight === '0px') {
            cur.style.height = '';
            cur.style.maxHeight = '';
            changed = true;
          }
        }
        try {
          const cs = getComputedStyle(cur);
          if (cs?.display === 'none') { cur.style.display = 'block'; changed = true; }
          if (cs?.visibility === 'hidden') { cur.style.visibility = 'visible'; changed = true; }
          if (cs?.opacity === '0') { cur.style.opacity = '1'; changed = true; }
        } catch {}
      }
      if (cur === stopAt) break;
      cur = cur.parentElement;
    }
    return changed;
  }

  function getBlankThinkingTurnKey() {
    const conv = currentConversationId || getConversationId(location.href) || 'unknown';
    const turnCount = collectResponseContainers(document).length;
    return `${conv}:${turnCount}`;
  }

  function expandCollapsedThoughtsInResponse(responseEl) {
    if (!responseEl) return false;
    let expanded = false;
    try {
      const thoughtContainers = responseEl.querySelectorAll?.(THOUGHT_CONTAINER_SELECTOR) || [];
      for (const tc of thoughtContainers) {
        for (const det of tc.querySelectorAll?.('details') || []) {
          if (!det.open) { det.open = true; expanded = true; }
        }
      }
      const candidates = responseEl.querySelectorAll?.('button, [role="button"], mat-expansion-panel-header') || [];
      for (const btn of candidates) {
        if (btn.closest?.('.mcp-blank-thinking-banner')) continue;
        if (btn.hasAttribute?.('data-mcp-thought-revealed')) continue;
        const label = (btn.textContent || btn.getAttribute?.('aria-label') || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
        const inThought = Boolean(btn.closest?.(THOUGHT_CONTAINER_SELECTOR));
        const isCollapsedToggle = btn.getAttribute?.('aria-expanded') === 'false' || BLANK_THINKING_LABEL_RE.test(label);
        if (!isCollapsedToggle) continue;
        if (!inThought && !/^(?:finished thinking|show thinking|thinking process)$/i.test(label)) continue;
        if (btn.getAttribute?.('aria-expanded') === 'true' || /^hide thinking$/i.test(label)) continue;
        btn.setAttribute?.('data-mcp-thought-revealed', '1');
        if (typeof triggerClick === 'function') triggerClick(btn);
        else btn.click?.();
        expanded = true;
      }
    } catch {}
    return expanded;
  }

  function revealTrueResponseFromFinishedThinking(responseEl, { allowReload = true } = {}) {
    if (!responseEl) return { revealed: false, reloaded: false, thoughtsExpanded: false, method: 'none' };

    // Stage 1: Unhide any collapsed/hidden response body nodes in DOM (zero reload, zero prompt)
    let unhidAny = false;
    try {
      const parentScope = (responseEl.parentElement && responseEl.parentElement !== document.body && responseEl.parentElement !== document.querySelector?.('main'))
        ? responseEl.parentElement
        : responseEl;
      const bodyNodes = parentScope.querySelectorAll?.(RESPONSE_BODY_REVEAL_SELECTOR) || [];
      for (const node of bodyNodes) {
        if (node.closest?.(THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], .mcp-blank-thinking-banner')) continue;
        if (!hasMeaningfulBodyInNode(node)) continue;
        if (isElementVisuallyHidden(node)) {
          if (unhideElementChain(node, parentScope)) unhidAny = true;
        }
      }
      if (unhidAny) {
        hydrateMediaInResponse(responseEl);
        if (!isBlankFinishedThinkingResponse(responseEl)) {
          clearBlankThinkingBanner(responseEl);
          consecutiveBlankThinking = 0;
          return { revealed: true, reloaded: false, thoughtsExpanded: false, method: 'dom-unhide' };
        }
      }
    } catch {}

    // Stage 2: One-shot server-sync reload per (conversationId, turnCount) to fetch persisted response
    const customReloadFn = typeof config.reloadFn === 'function' ? config.reloadFn : null;
    const canAutoReload = allowReload && config.autoRevealReload !== false && (!isFixture || Boolean(customReloadFn));
    if (canAutoReload) {
      const promptEd = findPromptEditor();
      const userBusy = !isFixture && promptEd && composerBusyWithUser(promptEd);
      const convId = currentConversationId || getConversationId(location.href);
      if (!userBusy && convId && convId !== 'root') {
        const turnKey = getBlankThinkingTurnKey();
        let prev = null;
        try {
          const rawSaved = sessionStorage.getItem(BLANK_THINKING_RELOAD_STORAGE_KEY);
          if (rawSaved) prev = JSON.parse(rawSaved);
        } catch {}
        const nowTs = Date.now();
        const alreadyReloadedThisTurn = Boolean(prev && prev.key === turnKey && (nowTs - Number(prev.ts || 0)) < BLANK_THINKING_RELOAD_COOLDOWN_MS);
        if (!alreadyReloadedThisTurn) {
          try {
            sessionStorage.setItem(BLANK_THINKING_RELOAD_STORAGE_KEY, JSON.stringify({ key: turnKey, ts: nowTs }));
          } catch {}
          updateBadge('🔄 Revealing true response…');
          try {
            if (customReloadFn) customReloadFn();
            else location.reload();
          } catch {}
          return { revealed: false, reloaded: true, thoughtsExpanded: false, method: 'tab-reload' };
        }
      }
    }

    // Stage 3: Expand collapsed "Finished thinking" / "Show thinking" drawer so user sees hidden output
    const thoughtsExpanded = expandCollapsedThoughtsInResponse(responseEl);
    return {
      revealed: false,
      reloaded: false,
      thoughtsExpanded,
      method: thoughtsExpanded ? 'thoughts-expanded' : 'none'
    };
  }

  function isBlankFinishedThinkingResponse(responseEl) {
    if (!responseEl || generating() || !completed(responseEl)) return false;
    if (responseIndicatesDisconnectedMcp(responseEl)) return false;
    const raw = responseText(responseEl);
    const hasThoughtNode = Boolean(responseEl.querySelector?.(THOUGHT_CONTAINER_SELECTOR));
    if (!hasThoughtNode && !BLANK_THINKING_LABEL_RE.test(raw)) return false;

    const excludeSel = THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], [class*="tool-call"], response-footer, .response-footer, message-actions, .message-actions, .mcp-inline-media-gallery, .mcp-inline-media-card, .mcp-local-media-token, .mcp-blank-thinking-banner, button';
    const bodyText = extractTextWithoutElements(responseEl, excludeSel)
      .split(/\r?\n/)
      .map(s => s.replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
      .filter(s => s && !BLANK_THINKING_CHROME_RE.test(s))
      .join(' ')
      .replace(/^[\s.,:;!?•\-–—]+$/, '')
      .trim();
    if (bodyText.length > 0) {
      // Check if all body text is trapped inside visually hidden elements; if hidden, treat as stuck so reveal can unhide it
      const visibleBodies = [...(responseEl.querySelectorAll?.(RESPONSE_BODY_REVEAL_SELECTOR) || [])].filter(
        n => !n.closest?.(THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], .mcp-blank-thinking-banner') && hasMeaningfulBodyInNode(n)
      );
      if (visibleBodies.length > 0 && visibleBodies.every(isElementVisuallyHidden)) {
        return true;
      }
      return false;
    }

    const mediaOrCode = responseEl.querySelectorAll?.('pre, table, video, audio, .mcp-inline-media-card, img') || [];
    for (const node of mediaOrCode) {
      if (node.closest?.(THOUGHT_CONTAINER_SELECTOR + ', .tool-call-card, [data-test-id*="tool"], .mcp-blank-thinking-banner')) continue;
      if (node.tagName === 'IMG') {
        if (node.hasAttribute?.('data-mcp-icon-patched')) continue;
        const src = node.currentSrc || node.getAttribute?.('src') || '';
        if (!src || src.startsWith('data:image/svg') || src.includes('gstatic.com')) continue;
      }
      return false;
    }
    return true;
  }

  function flagBlankFinishedThinkingResponse(responseEl, { exhausted = false, thoughtsExpanded = false } = {}) {
    if (!responseEl) return false;
    try {
      const msg = exhausted
        ? 'Repeated blank "Finished thinking" turns — thread context is likely saturated. Start a new chat or retry concisely.'
        : (thoughtsExpanded
          ? 'Blank "Finished thinking" turn detected — expanded hidden thoughts. Reload tab to re-sync or retry concisely.'
          : 'Blank "Finished thinking" turn detected (stream dropped or context overloaded).');
      const existing = responseEl.querySelector?.('.mcp-blank-thinking-banner');
      if (existing) {
        const txtNode = existing.querySelector?.('.mcp-blank-thinking-msg');
        if (txtNode) txtNode.textContent = msg;
        existing.setAttribute('data-exhausted', exhausted ? '1' : '0');
        blankThinkingBannerNodes.add(responseEl);
        return true;
      }
      if (typeof document.createElement !== 'function') {
        blankThinkingBannerNodes.add(responseEl);
        return true;
      }
      const banner = document.createElement('div');
      banner.className = 'mcp-blank-thinking-banner';
      banner.setAttribute('data-mcp-blank-thinking-flagged', '1');
      banner.setAttribute('data-exhausted', exhausted ? '1' : '0');
      banner.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0;padding:8px 12px;border:1px solid #000000;border-radius:8px;background:#ffffff;color:#000000;font-size:12px;line-height:1.4;font-family:system-ui,-apple-system,sans-serif;';

      const msgSpan = document.createElement('span');
      msgSpan.className = 'mcp-blank-thinking-msg';
      msgSpan.style.cssText = 'flex:1 1 240px;font-weight:600;color:#000000;';
      msgSpan.textContent = msg;
      banner.appendChild(msgSpan);

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'mcp-blank-thinking-retry';
      retryBtn.textContent = 'Retry Concise';
      retryBtn.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid #000000;background:#000000;color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;';
      retryBtn.addEventListener('click', () => {
        void forceProceed('Blank thinking banner retry', config.blankThinkingRecoveryPrompt || BLANK_THINKING_RECOVERY_TEXT);
      });
      banner.appendChild(retryBtn);

      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'mcp-blank-thinking-reload';
      reloadBtn.textContent = 'Reveal / Reload';
      reloadBtn.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid #000000;background:#ffffff;color:#000000;font-size:11px;font-weight:700;cursor:pointer;';
      reloadBtn.addEventListener('click', () => {
        try { sessionStorage.removeItem?.(BLANK_THINKING_RELOAD_STORAGE_KEY); } catch {}
        try {
          if (typeof config.reloadFn === 'function') config.reloadFn();
          else location.reload();
        } catch {}
      });
      banner.appendChild(reloadBtn);

      responseEl.appendChild(banner);
      blankThinkingBannerNodes.add(responseEl);
      return true;
    } catch {
      return false;
    }
  }

  function checkProceedPrompt() {
    patchMcpConnectorIcons();
    if (generating() || pending) { candidate = null; return; }
    if (!isEstablishedConversationTab() || !chatUsesMcp()) { candidate = null; return; }
    const lastResponse = latestResponse();
    if (!lastResponse || !visible(lastResponse)) return;
    hydrateMediaInResponse(lastResponse);
    if (hasNewerUser(lastResponse) || processedResponses.has(lastResponse)) return;

    const rawText = responseText(lastResponse);
    const cleanText = extractResponseTextWithoutCode(lastResponse);
    const blankThinking = isBlankFinishedThinkingResponse(lastResponse);
    if (!blankThinking && cleanText.length > 0) consecutiveBlankThinking = 0;
    if (!rawText || (!blankThinking && processedTexts.has(rawText))) return;
    if (!candidate || candidate.node !== lastResponse || candidate.text !== rawText) {
      candidate = { node: lastResponse, text: rawText, cleanText, since: performance.now() };
      return;
    }
    const elapsed = performance.now() - candidate.since;
    if (elapsed < QUIET_MS || !completed(lastResponse)) return;

    const disconnectedTurn = responseIndicatesDisconnectedMcp(lastResponse);
    const hasConfirmedToolExec = isFixture || conversationHasMcpToolExecution();
    if (blankThinking) {
      if (elapsed < BLANK_THINKING_QUIET_MS) return;
      const revealRes = revealTrueResponseFromFinishedThinking(lastResponse, { allowReload: true });
      if (revealRes.revealed || revealRes.reloaded) return;
      const canAutoRecoverBlank = hasConfirmedToolExec && config.autoRecoverBlankThinking !== false && consecutiveBlankThinking < BLANK_THINKING_MAX_RETRIES;
      flagBlankFinishedThinkingResponse(lastResponse, { exhausted: !canAutoRecoverBlank, thoughtsExpanded: revealRes.thoughtsExpanded });
      if (!canAutoRecoverBlank) {
        processedResponses.add(lastResponse);
        updateBadge('Blank "Finished thinking" — start a new chat');
        return;
      }
      const promptEdBlank = findPromptEditor();
      if (!promptEdBlank) {
        updateBadge('Waiting for chat prompt editor');
        return;
      }
      if (!isFixture && composerBusyWithUser(promptEdBlank)) return;
      const attemptNum = consecutiveBlankThinking + 1;
      const waitMsBlank = nextActionDelayMs();
      const targetConnectorsBlank = detectActiveConnectors();
      const replyTextBlank = config.blankThinkingRecoveryPrompt || BLANK_THINKING_RECOVERY_TEXT;
      updateBadge(`Recovering blank turn (${attemptNum}/${BLANK_THINKING_MAX_RETRIES})…`);
      pending = { node: lastResponse, text: '', blankThinking: true, automated: !isFixture, replyText: replyTextBlank, connectorNames: targetConnectorsBlank, connectorName: targetConnectorsBlank.join(' + '), waitMs: waitMsBlank, conversationId: currentConversationId, startHref: location.href };
      void sendProceedReply(pending);
      return;
    }

    const tail = (cleanText || '').replace(/\(e\.g\.[^)]*\)/gi, '').slice(-260);
    if (disconnectedTurn && typeof document.createElement === 'function' && !lastResponse.querySelector?.('.mcp-reconnect-banner')) {
      try {
        const rcBanner = document.createElement('div');
        rcBanner.className = 'mcp-reconnect-banner';
        rcBanner.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0;padding:8px 12px;border:1px solid #000000;border-radius:8px;background:#ffffff;color:#000000;font-size:12px;line-height:1.4;font-family:system-ui,-apple-system,sans-serif;';
        const rcMsg = document.createElement('span');
        rcMsg.style.cssText = 'flex:1 1 220px;font-weight:600;color:#000000;';
        rcMsg.textContent = 'MCP connector dropped on this turn — click to re-attach @ card & resume.';
        const rcBtn = document.createElement('button');
        rcBtn.type = 'button';
        rcBtn.textContent = `Reconnect @${detectActiveConnector()} & Proceed`;
        rcBtn.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid #000000;background:#000000;color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;';
        rcBtn.addEventListener('click', () => {
          void forceProceed('Reconnect dropped MCP turn', REFUSAL_RECOVERY_TEXT);
        });
        rcBanner.append(rcMsg, rcBtn);
        lastResponse.appendChild(rcBanner);
      } catch {}
    }
    const matched = !disconnectedTurn && (MAGIC_WORD_PATTERN.test(tail) || PROCEED_PATTERNS.some(pat => pat.test(tail)));
    const refused = !matched && !disconnectedTurn && hasConfirmedToolExec && config.autoRecoverRefusal !== false && consecutiveRefusals < 2 && REFUSAL_PATTERN.test(tail);
    const liveOwnsActiveFollowUp = (() => {
      if (isFixture) return Boolean(lastBridgeState?.activeFollowUp);
      if (!lastBridgeState?.activeFollowUp || !nudgeConnectorMatchesConversation(lastBridgeState)) return false;
      const toolConv = String(lastBridgeState.lastToolConvId || '').trim();
      if (toolConv && currentConversationId && currentConversationId !== 'root') {
        return toolConv === currentConversationId;
      }
      const convWs = inferConversationWorkspace();
      const fuWs = String(lastBridgeState.activeFollowUp?.workspace || lastBridgeState.lastToolWorkspace || '').trim();
      if (convWs && fuWs && fuWs !== 'mcp' && fuWs !== 'custom') {
        return convWs.toLowerCase() === fuWs.toLowerCase();
      }
      return false;
    })();
    const bridgeHasActiveTask = Boolean(liveOwnsActiveFollowUp && !lastBridgeState?.hasRunningJobs && !lastBridgeState?.inFlight && lastAutoContinuedResponse !== lastResponse);
    const customStallConfigured = Number.isFinite(config.stallTimeoutMs) && config.stallTimeoutMs > 0;
    const liveStallWaitMs = isFixture ? 4000 : STALL_MS;
    const stalledAfterTool = !matched && !refused && !disconnectedTurn && hasConfirmedToolExec && !/[?]\s*$/.test(tail) && (
      (bridgeHasActiveTask && elapsed >= liveStallWaitMs) ||
      (customStallConfigured && elapsed >= STALL_MS && /\b(?:completed|tool|step|done|updated)\b/i.test(tail))
    );
    if (!matched && !refused && !stalledAfterTool) return;

    const promptEd = findPromptEditor();
    if (!promptEd) {
      updateBadge('Waiting for chat prompt editor');
      return;
    }
    if (!isFixture && composerBusyWithUser(promptEd)) return;

    if (refused) consecutiveRefusals++; else consecutiveRefusals = 0;
    if (bridgeHasActiveTask) lastAutoContinuedResponse = lastResponse;

    const waitMs = nextActionDelayMs();
    const targetConnectors = detectActiveConnectors();
    const replyText = refused ? (config.refusalRecoveryPrompt || REFUSAL_RECOVERY_TEXT) : 'Proceed';
    pending = { node: lastResponse, text: rawText, stalled: stalledAfterTool, refused, automated: !isFixture, replyText, connectorNames: targetConnectors, connectorName: targetConnectors.join(' + '), waitMs, conversationId: currentConversationId, startHref: location.href };
    void sendProceedReply(pending);
  }

  async function forceProceed(reason = 'Manual nudge', customPrompt = 'Proceed', customConnector = null, opts = {}) {
    const isAutomated = Boolean(opts && opts.automated);
    if (isAutomated) {
      if (composerBusyWithUser(findPromptEditor())) return false;
      if (!active() && !opts.allowResumePaused) return false;
    }
    if (!active()) {
      if (!isAutomated) lastUserEditAt = 0;
      resume('Resumed via forceProceed');
    }
    if (pending || generating()) return false;
    const last = latestResponse();
    const waitMs = nextActionDelayMs();
    const explicitList = Array.isArray(customConnector) ? dedupeConnectorList(customConnector) : [];
    const targetConnectors = explicitList.length ? explicitList : detectActiveConnectors(customConnector);
    const replyText = (typeof customPrompt === 'string' && customPrompt.trim()) ? customPrompt.trim() : 'Proceed';
    pending = { node: last, text: last ? responseText(last) : '', forced: true, automated: isAutomated, reason, replyText, connectorNames: targetConnectors, connectorName: targetConnectors.join(' + '), waitMs, conversationId: currentConversationId, startHref: location.href };
    return Boolean(await sendProceedReply(pending));
  }

  const REAL_MEDIA_REF_IN_TEXT_RE = /(?:\/media\/|\/api\/media\?path=|\[LOCAL_MEDIA:[^\]\r\n$<>{}]{1,260}\.(?:png|jpe?g|webp|gif|svg|bmp|ico|mp4|webm|mov|ogv|mp3|wav|ogg|m4a|flac|aac|opus|glb|obj)\b)/i;
  let cachedHasLocalMediaEpoch = -1;
  let cachedHasLocalMediaVal = false;
  function tabHasAnyLocalMediaReference() {
    if (!document.body) return false;
    if (cachedHasLocalMediaEpoch === domMutationEpoch) return cachedHasLocalMediaVal;
    let found = Boolean(document.querySelector('.mcp-inline-media-card, img[src*="/media/"], img[data-media-raw-src], video[src*="/media/"], video[data-media-raw-src], audio[src*="/media/"], audio[data-media-raw-src], a[href*="/media/"], a[data-mcp-media-key]'));
    if (!found) {
      const bodyTxt = document.body.textContent || '';
      found = REAL_MEDIA_REF_IN_TEXT_RE.test(bodyTxt);
    }
    cachedHasLocalMediaEpoch = domMutationEpoch;
    cachedHasLocalMediaVal = found;
    return found;
  }

  async function fetchNudgePayload(signal) {
    const params = [];
    if (lastHydratedMediaId && lastHydratedMediaId > 0) {
      params.push(`sinceMediaId=${lastHydratedMediaId}`);
      if (!isFixture && !config.hydrateInitialMedia) params.push('omitDataUri=1');
    } else if (!isFixture && !config.hydrateInitialMedia && !tabHasAnyLocalMediaReference()) {
      params.push('sinceMediaId=9007199254740991', 'omitDataUri=1');
    } else if (!isFixture && !config.hydrateInitialMedia) {
      params.push('omitDataUri=1');
    }
    if (!isFixture) {
      if (currentConversationId) params.push(`conv=${encodeURIComponent(currentConversationId)}`);
      params.push(`tab=${encodeURIComponent(instanceId)}`);
      params.push(`gen=${generating() ? '1' : '0'}`);
      const strictConns = detectConversationConnectorsStrict();
      if (strictConns.length) params.push(`conn=${encodeURIComponent(strictConns.join('+'))}`);
      if (location.origin === 'https://gemini.google.com') {
        params.push(`url=${encodeURIComponent(location.origin + location.pathname)}`);
      }
      const tWs = inferConversationWorkspace();
      if (tWs) params.push(`tabWs=${encodeURIComponent(tWs)}`);
      try {
        const acctEl = document.querySelector('a[aria-label*="Google Account:" i], button[aria-label*="Google Account:" i], img[alt*="Google Account:" i]');
        const acctRaw = acctEl ? (acctEl.getAttribute('aria-label') || acctEl.getAttribute('alt') || '') : '';
        const emailMatch = acctRaw.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        const uMatch = location.pathname.match(/^\/u\/(\d+)\b/);
        const acctTag = emailMatch ? emailMatch[1] : (uMatch ? `Google /u/${uMatch[1]}` : '');
        if (acctTag) params.push(`acct=${encodeURIComponent(acctTag)}`);
        const cleanDocTitle = (document.title || '').replace(/\s+/g, ' ').trim().slice(0, 90);
        if (cleanDocTitle) params.push(`title=${encodeURIComponent(cleanDocTitle)}`);
        const hasPendingAllow = Boolean(document.querySelector('button[aria-label*="Allow" i], button[data-test-id*="confirm" i]'));
        if (hasPendingAllow) params.push('allowWait=1');
      } catch {}
      if (Array.isArray(lastBridgeState?.runningJobIds)) {
        for (const rJid of lastBridgeState.runningJobIds) conversationMentionsJobId(rJid);
      }
      if (Array.isArray(lastBridgeState?.outbox)) {
        for (const ob of lastBridgeState.outbox) {
          if (ob?.jobReceipt?.jobId) conversationMentionsJobId(ob.jobReceipt.jobId);
        }
      }
      if (conversationOwnedJobIds.size > 0) {
        params.push(`jobs=${encodeURIComponent([...conversationOwnedJobIds].slice(-12).join(','))}`);
      }
    } else {
      if (currentConversationId) params.push(`conv=${encodeURIComponent(currentConversationId)}`);
      params.push(`tab=${encodeURIComponent(instanceId)}`);
      if (location.origin === 'https://gemini.google.com') {
        params.push(`url=${encodeURIComponent(location.origin + location.pathname)}`);
      }
    }
    const queryUrl = params.length
      ? `${NUDGE_URL}${NUDGE_URL.includes('?') ? '&' : '?'}${params.join('&')}`
      : NUDGE_URL;
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try {
        const extResult = await new Promise(resolve => {
          chrome.runtime.sendMessage({ type: 'MCP_POLL_NUDGE', url: queryUrl }, resp => resolve(resp || null));
        });
        if (extResult?.ok && extResult.data) return extResult.data;
      } catch {}
    }
    const res = await fetch(queryUrl, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', signal });
    if (!res.ok) return null;
    return await res.json();
  }

  function deriveAckUrl() {
    try {
      const u = new URL(NUDGE_URL, location.origin);
      u.search = '';
      if (u.pathname.endsWith('/nudge')) {
        u.pathname = u.pathname.slice(0, -6) + '/ack';
        return u.toString();
      }
    } catch {}
    return 'http://127.0.0.1:8788/api/autopilot/ack';
  }

  function deriveScheduleAckUrl() {
    try {
      const u = new URL(NUDGE_URL, location.origin);
      u.search = '';
      if (u.pathname.endsWith('/nudge')) {
        u.pathname = u.pathname.slice(0, -6) + '/schedule-ack';
        return u.toString();
      }
    } catch {}
    return 'http://127.0.0.1:8788/api/autopilot/schedule-ack';
  }

  const deliveredScheduleRunIds = new Set();

  async function ackRemoteSchedule(payload) {
    const ackUrl = deriveScheduleAckUrl();
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try {
        const extAck = await new Promise(resolve => {
          chrome.runtime.sendMessage({ type: 'MCP_ACK_SCHEDULE', url: ackUrl, payload }, resp => resolve(resp || null));
        });
        if (extAck && extAck.ok) return extAck;
      } catch {}
    }
    try {
      const res = await fetch(ackUrl, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {})
      });
      if (res.ok) return await res.json();
    } catch {}
    return { ok: false, leased: false };
  }

  function canAcceptScheduledRun(run) {
    if (!run || typeof run !== 'object' || !run.runId) return false;
    if (deliveredScheduleRunIds.has(run.runId)) return false;
    if (!isEstablishedConversationTab()) return false;
    const targetConv = String(run.targetConversationId || '').trim();
    if (targetConv) {
      return currentConversationId === targetConv;
    }
    if (!isFixture) {
      if (!chatUsesMcp()) return false;
      const targetWs = String(run.workspace || '').trim().toLowerCase();
      const convWs = String(inferConversationWorkspace() || '').trim().toLowerCase();
      if (convWs && targetWs && targetWs !== 'mcp' && targetWs !== 'custom' && convWs !== targetWs) {
        return false;
      }
      if (targetWs && targetWs !== 'mcp' && targetWs !== 'custom' && (!convWs || convWs !== targetWs)) {
        return false;
      }
    }
    return true;
  }

  async function deliverDueScheduledRuns(data) {
    const list = Array.isArray(data?.dueSchedules) ? data.dueSchedules : [];
    if (!list.length || pending || generating() || !isEstablishedConversationTab()) return false;
    const ed = findPromptEditor();
    if (composerBusyWithUser(ed)) {
      return false;
    }
    for (const run of list) {
      if (!canAcceptScheduledRun(run)) continue;
      if (!active() && run.wakePausedAutopilot === false) continue;
      const lease = await ackRemoteSchedule({
        action: 'lease',
        runId: run.runId,
        conversationId: currentConversationId || '',
        tabId: instanceId,
        leaseMs: 60000
      });
      if (!lease || !lease.leased) continue;
      let sent = false;
      try {
        const connectors = Array.isArray(run.connectors) && run.connectors.length
          ? run.connectors
          : (data?.serverName ? [data.serverName] : null);
        sent = await forceProceed(
          `Scheduled task: ${run.title || run.scheduleId} (#${run.seq}/${run.maxRuns})`,
          run.prompt || 'Proceed',
          connectors,
          { automated: true, allowResumePaused: run.wakePausedAutopilot !== false }
        );
      } finally {
        if (sent) {
          deliveredScheduleRunIds.add(run.runId);
          if (deliveredScheduleRunIds.size > 128) {
            deliveredScheduleRunIds.delete(deliveredScheduleRunIds.values().next().value);
          }
          await ackRemoteSchedule({
            action: 'complete',
            runId: run.runId,
            conversationId: currentConversationId || '',
            tabId: instanceId
          });
        } else {
          await ackRemoteSchedule({
            action: 'release',
            runId: run.runId,
            conversationId: currentConversationId || '',
            tabId: instanceId,
            error: 'deferred_until_editor_ready'
          });
        }
      }
      if (sent) return true;
    }
    return false;
  }

  async function claimRemoteNudge(nudgeId) {
    const ackUrl = deriveAckUrl();
    const payload = {
      nudgeId: Number(nudgeId) || 0,
      conversationId: currentConversationId || '',
      tabId: instanceId
    };
    if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      try {
        const extAck = await new Promise(resolve => {
          chrome.runtime.sendMessage({ type: 'MCP_ACK_NUDGE', url: ackUrl, payload }, resp => resolve(resp || null));
        });
        if (extAck && typeof extAck.claimed === 'boolean' && extAck.ok) return extAck.claimed;
      } catch {}
    }
    try {
      const res = await fetch(ackUrl, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const json = await res.json();
        if (json && typeof json.claimed === 'boolean') return json.claimed;
      }
    } catch {}
    return true;
  }

  function nudgeConnectorMatchesConversation(data) {
    if (isFixture) return true;
    const targetConn = canonicalConnectorLabel(data?.targetConnector || data?.serverName || '');
    if (!targetConn) return true;
    const strictConns = detectConversationConnectorsStrict();
    if (!strictConns.length) return false;
    return strictConns.some(c => c.toLowerCase() === targetConn.toLowerCase());
  }

  function canAcceptRemoteNudge(data) {
    if (!data || typeof data !== 'object') return false;
    if (isFixture && config.enableRemoteNudge === true) return true;
    if (!isEstablishedConversationTab()) return false;
    const myClaimer = currentConversationId;
    if (data.claimedBy && data.claimedBy !== myClaimer) return false;
    if (!nudgeConnectorMatchesConversation(data)) return false;

    const reasonStr = String(data.reason || '');
    const isJobOrErrorNudge = Boolean(data.jobReceipt) || /^(?:native|background)\s+job\b|\b(?:failed|error|watchdog|crash|exception|timeout)\b/i.test(reasonStr);
    const lastResp = latestResponse();
    if (isJobOrErrorNudge && lastResp && responseIndicatesDisconnectedMcp(lastResp)) return false;

    const targetConv = String(data.targetConversationId || data.jobReceipt?.originConvId || '').trim();
    const convVerified = Boolean(data.originConvVerified || data.jobReceipt?.originConvVerified);
    if (targetConv && targetConv !== currentConversationId) {
      return false;
    }

    const jobId = String(data.jobReceipt?.jobId || '').trim();
    if (jobId) {
      if (conversationMentionsJobId(jobId)) return true;
      if (convVerified && targetConv && currentConversationId && currentConversationId !== 'root' && targetConv === currentConversationId) {
        return true;
      }
      return false;
    }

    const targetWs = String(data.targetWorkspace || data.jobReceipt?.workspace || '').trim();
    const convWs = inferConversationWorkspace();
    if (convWs && targetWs && convWs.toLowerCase() !== targetWs.toLowerCase()) {
      return false;
    }

    if (isJobOrErrorNudge) {
      if (convVerified && targetConv && currentConversationId && currentConversationId !== 'root' && targetConv === currentConversationId) {
        return true;
      }
      if (!conversationHasMcpToolExecution()) return false;
      if (targetWs && targetWs.toLowerCase() !== 'mcp' && targetWs.toLowerCase() !== 'custom') {
        return Boolean(convWs && convWs.toLowerCase() === targetWs.toLowerCase());
      }
      return Boolean(targetConv && currentConversationId && currentConversationId !== 'root' && targetConv === currentConversationId);
    }

    if (targetWs && targetWs.toLowerCase() !== 'mcp' && targetWs.toLowerCase() !== 'custom' && !convVerified) {
      if (!convWs || convWs.toLowerCase() !== targetWs.toLowerCase()) return false;
    }
    return true;
  }

  function tabOwnsRunningBridgeWork(data) {
    if (!data || (!data.hasRunningJobs && !(Number(data.inFlight) > 0))) return false;
    if (isFixture) return Boolean(data.hasRunningJobs || Number(data.inFlight) > 0);
    if (!isEstablishedConversationTab()) return false;
    if (!nudgeConnectorMatchesConversation(data)) return false;
    const lastResp = latestResponse();
    if (lastResp && responseIndicatesDisconnectedMcp(lastResp)) return false;
    const jobIds = Array.isArray(data.runningJobIds) ? data.runningJobIds : [];
    if (jobIds.some(jid => conversationMentionsJobId(jid))) return true;
    if (jobIds.length > 0 && Number(data.inFlight || 0) === 0) return false;
    if (!conversationHasMcpToolExecution()) return false;
    const convWs = inferConversationWorkspace();
    const jobWorkspaces = Array.isArray(data.runningJobWorkspaces) ? data.runningJobWorkspaces : [];
    if (convWs && jobWorkspaces.length > 0 && !jobWorkspaces.some(w => String(w).toLowerCase() === convWs.toLowerCase())) {
      return false;
    }
    const jobConvs = Array.isArray(data.runningJobConvIds) ? data.runningJobConvIds : [];
    if (currentConversationId && currentConversationId !== 'root' && jobConvs.includes(currentConversationId)) return true;
    if (jobConvs.length > 0 && currentConversationId && currentConversationId !== 'root' && !jobConvs.includes(currentConversationId)) {
      return false;
    }
    if (convWs && jobWorkspaces.length > 0) {
      return jobWorkspaces.some(w => String(w).toLowerCase() === convWs.toLowerCase());
    }
    return false;
  }

  function applyRecentMediaFromBridge(recentMedia, opts = {}) {
    const fromPoll = Boolean(opts && opts.fromPoll);
    if (opts?.bridgeData) {
      if (typeof opts.bridgeData.activeWorkspace === 'string') bridgeActiveWorkspace = opts.bridgeData.activeWorkspace;
      if (opts.bridgeData.workspaceRoots && typeof opts.bridgeData.workspaceRoots === 'object') {
        bridgeWorkspaceRoots = opts.bridgeData.workspaceRoots;
      }
    }
    if (!Array.isArray(recentMedia)) return;
    if (!recentMedia.length) {
      if (lastHydratedMediaId === null) lastHydratedMediaId = 0;
      return;
    }
    if (fromPoll && !isFixture && lastHydratedMediaId !== null && recentMedia.every(m => (Number(m?.id) || 0) <= lastHydratedMediaId && !m?.dataUri)) {
      return;
    }
    const lastResp = latestResponse();
    const lastRespWs = lastResp ? inferTurnWorkspace(lastResp) : '';
    const domTxtSnap = fromPoll ? (document.body?.textContent || '') : '';
    const hasMediaDomNodes = fromPoll ? Boolean(document.querySelector('.mcp-inline-media-card, img:not([data-mcp-icon-patched]), video, audio, a[href*="/media/"], a[href^="sandbox:"], a[href^="file:"]')) : true;
    const domMayNeedItem = (cleanPath, baseName) => {
      if (!fromPoll || isFixture) return true;
      if (baseName && domTxtSnap.includes(baseName)) return true;
      if (cleanPath && domTxtSnap.includes(cleanPath)) return true;
      if (!hasMediaDomNodes) return false;
      for (const el of document.querySelectorAll('img:not([data-mcp-icon-patched]), video, audio, a[href], .mcp-inline-media-card')) {
        const ref = (el.getAttribute('data-media-key') || el.getAttribute('data-media-raw-src') || el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('alt') || '');
        if ((baseName && ref.includes(baseName)) || (cleanPath && ref.includes(baseName ? baseName : cleanPath))) return true;
      }
      return false;
    };
    const freshForAutoAttach = [];
    for (const item of recentMedia) {
      if (!item) continue;
      const rawTarget = isFixture ? (item.url || item.localUrl || '') : (item.localUrl || item.url || '');
      const clean = normalizeMediaUrl(rawTarget);
      const cleanPublic = item.url ? item.url.trim().replace(/[),.;\]>\x60'"]+$/, '') : '';
      const cleanPath = typeof item.path === 'string' ? item.path.replaceAll('\\', '/').replace(/^\/+/, '') : '';
      const baseName = item.fileName || (cleanPath ? cleanPath.split('/').pop() : '');
      const itemWs = (typeof item.workspace === 'string' && item.workspace.trim()) || extractWsFromUrl(clean) || extractWsFromUrl(cleanPublic) || '';
      const mKey = canonicalMediaKey(clean || cleanPublic);
      const prevMeta = mKey ? mediaMetaCache.get(mKey) : null;
      const incomingItemRank = inferMediaQualityRank(clean || cleanPublic, item);
      const itemMeta = {
        previewCompressed: Boolean(item.previewCompressed),
        mediaQuality: item.mediaQuality || (item.previewCompressed ? 'preview' : 'full'),
        imageQualityRank: incomingItemRank,
        originalSize: Number(item.originalSize || item.size || 0),
        previewSize: Number(item.previewSize || 0),
        width: Number(item.width || 0),
        height: Number(item.height || 0),
        originalWidth: Number(item.originalWidth || 0),
        originalHeight: Number(item.originalHeight || 0),
        workspace: itemWs
      };
      const keepHigherQuality = Boolean((prevMeta?.fullStreamHydrated || prevMeta?.fullImageHydrated || (prevMeta?.imageQualityRank || 0) > incomingItemRank) && item.previewCompressed);
      if (mKey && !keepHigherQuality) {
        mediaMetaCache.set(mKey, { ...(prevMeta || {}), ...itemMeta });
      }
      const shouldKeepDataUri = domMayNeedItem(cleanPath, baseName);
      const existingFullUri = keepHigherQuality ? (getCachedDataUri(clean) || (mKey ? mediaDataUriCache.get(mKey) : null) || (cleanPublic ? getCachedDataUri(cleanPublic) : null)) : null;
      const cachedDataUri = existingFullUri
        || (shouldKeepDataUri && typeof item.dataUri === 'string' && item.dataUri.startsWith('data:')
          ? item.dataUri
          : (getCachedDataUri(clean) || (cleanPublic ? getCachedDataUri(cleanPublic) : null) || null));
      if (cachedDataUri && !keepHigherQuality && shouldKeepDataUri) {
        if (clean) setCachedDataUri(clean, cachedDataUri);
        if (cleanPublic) setCachedDataUri(cleanPublic, cachedDataUri);
        applyHydratedDataUriToDom(null, clean || cleanPublic, cachedDataUri, itemMeta);
      }
      if (clean && cleanPath) {
        const cacheEntry = {
          url: clean,
          dataUri: shouldKeepDataUri ? cachedDataUri : null,
          fileName: baseName,
          workspace: itemWs,
          previewCompressed: keepHigherQuality ? false : Boolean(item.previewCompressed),
          mediaQuality: keepHigherQuality ? (prevMeta?.mediaQuality || 'full') : itemMeta.mediaQuality
        };
        if (itemWs) setMediaPathCacheBounded(`${itemWs}:${cleanPath}`, cacheEntry);
        const prevUnqual = mediaByPathCache.get(cleanPath);
        if (!prevUnqual || !prevUnqual.workspace || prevUnqual.workspace === itemWs || itemWs === bridgeActiveWorkspace) {
          setMediaPathCacheBounded(cleanPath, cacheEntry);
        }
      }
      const itemTs = Number(item.timestamp) || 0;
      const itemId = Number(item.id) || 0;
      if (!fromPoll && chatUsesMcp()) {
        const wsCompatible = !lastRespWs || !itemWs || lastRespWs === itemWs;
        if (wsCompatible && (isFixture || (!autoAttachedMediaIds.has(itemId) && (!itemTs || itemTs >= bootWallMs - 30000)))) {
          freshForAutoAttach.push(item);
        }
      }
    }
    const maxId = Math.max(0, ...recentMedia.map(m => Number(m?.id) || 0));
    lastHydratedMediaId = Math.max(lastHydratedMediaId ?? 0, maxId);
    if (lastResp && freshForAutoAttach.length) {
      for (const m of freshForAutoAttach) {
        if (m?.id) autoAttachedMediaIds.add(Number(m.id));
      }
      hydrateMediaInResponse(lastResp, freshForAutoAttach);
    }
    if (!isFixture && chatUsesMcp()) {
      hydrateAllResponses([]);
    }
  }

  const handledNudgeIds = new Set();
  const jobDrawerExpandGraceMap = new Map();
  let handledNudgeConvId = currentConversationId;

  async function pollRemoteNudge(mediaOnly = false) {
    if (isExtensionContextDead()) { try { iconObserver.disconnect(); } catch {} stop('Extension reloaded', false); return; }
    syncConversationContextOnUrlChange();
    if (handledNudgeConvId !== currentConversationId) {
      handledNudgeConvId = currentConversationId;
      handledNudgeIds.clear();
    }
    if (config.enableRemoteNudge === false || (isFixture && config.enableRemoteNudge !== true) || nudgeInFlight) return;
    if (isFixture && (!active() || pending || !chatUsesMcp())) return;
    const minPollGapMs = (!isFixture && document.visibilityState === 'hidden' && (!active() || !chatUsesMcp())) ? 15000 : 2500;
    if (performance.now() - lastNudgeCheckAt < minPollGapMs) return;
    lastNudgeCheckAt = performance.now();
    nudgeInFlight = true;
    const abortCtrl = new AbortController();
    const fetchTimer = setTimeout(() => abortCtrl.abort(), 2500);
    try {
      const data = await fetchNudgePayload(abortCtrl.signal);
      if (!data) return;
      if (data?.streamId && lastStreamId && data.streamId !== lastStreamId) {
        lastNudgeId = 0;
        handledNudgeIds.clear();
        lastHydratedMediaId = 0;
        autoAttachedMediaIds.clear();
      }
      if (data?.streamId) lastStreamId = data.streamId;
      applyRecentMediaFromBridge(data?.recentMedia, { fromPoll: true, bridgeData: data });
      lastBridgeState = data;
      try { syncGlbShadowControlPill(data); } catch {}
      const maxServerSeq = computeMaxBridgeNudgeSeq(data);
      if (lastNudgeId === null) {
        lastNudgeId = maxServerSeq;
        if (active() && !pending && !generating()) updateBadge();
        return;
      }
      if (active() && !pending && !generating()) updateBadge();
      if (mediaOnly || pending || !isEstablishedConversationTab()) return;
      const allowScheduleWake = isFixture ? config.enableRemoteNudge === true : config.enableRemoteNudge !== false;
      if (allowScheduleWake && Array.isArray(data?.dueSchedules) && data.dueSchedules.length > 0) {
        const deliveredSched = await deliverDueScheduledRuns(data);
        if (deliveredSched) return;
      }
      if (!active() || !chatUsesMcp()) return;
      const nowRunningForTab = tabOwnsRunningBridgeWork(data);
      wasRunningJobs = nowRunningForTab;
      if (nowRunningForTab) {
        lastDomProgressAt = Date.now();
        if (data?.hasRunningJobs) updateBadge('⏳ PC Job Running…');
        return;
      }
      const id = Number(data?.nudgeId ?? data?.seq) || 0;
      if (generating() || id <= lastNudgeId || handledNudgeIds.has(id)) return;
      if (data?.requestedAt && (Date.now() - Number(data.requestedAt)) > 15 * 60 * 1000) {
        handledNudgeIds.add(id);
        return;
      }
      if (!isFixture && data?.requestedAt && Number(data.requestedAt) < (conversationEnteredWallMs - 2000) && !conversationMentionsJobId(data?.jobReceipt?.jobId)) {
        handledNudgeIds.add(id);
        return;
      }
      const isLegacyShortBgPrompt = !data?.jobReceipt && typeof data?.prompt === 'string' && /Background job .* finished with status/i.test(data.prompt);
      const allowRemoteWakeup = isFixture ? config.enableRemoteNudge === true : config.enableRemoteNudge !== false;
      if (!isLegacyShortBgPrompt && allowRemoteWakeup) {
        if (!canAcceptRemoteNudge(data)) {
          if (revealCollapsedToolDrawersForJobCheck(data)) {
            jobDrawerExpandGraceMap.set(id, Date.now() + 3500);
            return;
          }
          const graceUntil = jobDrawerExpandGraceMap.get(id) || 0;
          if (graceUntil > Date.now()) {
            return;
          }
          jobDrawerExpandGraceMap.delete(id);
          handledNudgeIds.add(id);
          if (handledNudgeIds.size > 64) handledNudgeIds.delete(handledNudgeIds.values().next().value);
          return;
        }
        jobDrawerExpandGraceMap.delete(id);
        if (composerBusyWithUser(findPromptEditor())) {
          return;
        }
        const wonClaim = await claimRemoteNudge(id);
        if (!wonClaim) {
          handledNudgeIds.add(id);
          return;
        }
        const preferredConn = data?.targetConnector || data?.serverName || null;
        const sent = await forceProceed(
          data?.reason || 'Dashboard remote nudge',
          data?.prompt || 'Proceed',
          isFixture ? null : preferredConn,
          { automated: !isFixture }
        );
        if (sent) {
          handledNudgeIds.add(id);
          if (handledNudgeIds.size > 64) handledNudgeIds.delete(handledNudgeIds.values().next().value);
        }
      } else {
        handledNudgeIds.add(id);
      }
    } catch {} finally {
      clearTimeout(fetchTimer);
      nudgeInFlight = false;
    }
  }

  function recoverStalledCheckpoint() {
    if (pending || !active() || !generating() || !lastBridgeState?.activeFollowUp) return false;
    if (!isFixture) {
      if (!nudgeConnectorMatchesConversation(lastBridgeState)) return false;
      if (!conversationHasMcpToolExecution()) return false;
      const lastR = latestResponse();
      if (lastR && responseIndicatesDisconnectedMcp(lastR)) return false;
      const toolConv = String(lastBridgeState.lastToolConvId || '').trim();
      if (toolConv && currentConversationId && currentConversationId !== 'root' && toolConv !== currentConversationId) {
        return false;
      }
      const convWs = inferConversationWorkspace();
      const fuWs = String(lastBridgeState.activeFollowUp?.workspace || lastBridgeState.lastToolWorkspace || '').trim();
      if (convWs && fuWs && convWs.toLowerCase() !== fuWs.toLowerCase()) {
        return false;
      }
      if (!toolConv && fuWs && fuWs !== 'mcp' && fuWs !== 'custom' && (!convWs || convWs.toLowerCase() !== fuWs.toLowerCase())) {
        return false;
      }
    }
    if (tabOwnsRunningBridgeWork(lastBridgeState)) return false;
    const lastCompleted = Number(lastBridgeState.lastToolCompletedAt) || 0;
    const serverNow = Number(lastBridgeState.serverNow) || Date.now();
    if (!lastCompleted || lastCompleted < bootWallMs) return false;
    const sinceToolDoneMs = Math.max(0, serverNow - lastCompleted);
    if (sinceToolDoneMs < 8000 || sinceToolDoneMs > 300000) return false;

    const lastResp = latestResponse();
    const currText = lastResp ? responseProgressSignature(lastResp) : '';
    if (currText !== lastObservedRespText) {
      lastObservedRespText = currText;
      lastDomProgressAt = Date.now();
      return false;
    }
    const nowPerf = Date.now();
    const domQuietMs = nowPerf - lastDomProgressAt;
    if (domQuietMs < 8000) return false;
    if (lastResp && completed(lastResp) && !generating()) return false;
    if (findAllowTarget()) return false;

    // Stage 1 (8s+ quiet after tool completion while turn is incomplete): force-expand collapsed tool drawers
    if (nowPerf - lastStallSyncAt >= 5000) {
      lastStallSyncAt = nowPerf;
      expandCollapsedToolDrawers(true);
      updateBadge('🔍 Waking hidden checkpoint…');
    }

    // Stage 2 (45s+ quiet after tool completion while turn is incomplete): auto-reload when opted in
    if (sinceToolDoneMs >= 45000 && domQuietMs >= 45000 && !isFixture) {
      if (config.allowAutoReload === true) {
        try {
          const lastReload = Number(sessionStorage.getItem('_gemini_autopilot_reload_ts') || 0);
          if (Date.now() - lastReload > 60000) {
            sessionStorage.setItem('_gemini_autopilot_reload_ts', String(Date.now()));
            updateBadge('🔄 Auto-refreshing stalled UI checkpoint…');
            location.reload();
            return true;
          }
        } catch {}
      }
    }
    return false;
  }


  // === AUTO-SAVE CLOUD GENERATED IMAGES TO LOCAL PC ===
  const autoSavedCloudImgNodes = new WeakSet();
  const autoSavedCloudImgUrls = new Set();

  function autoSaveCloudImagesInDOM() {
    try {
      const responses = collectResponseContainers(document);
      for (const resp of responses) {
        const imgs = resp.querySelectorAll('img');
        for (const img of imgs) {
          if (autoSavedCloudImgNodes.has(img)) continue;
          if (img.closest('.mcp-inline-media-card, .mcp-inline-media-gallery') || img.hasAttribute('data-mcp-hydrated') || img.hasAttribute('data-media-raw-src') || img.hasAttribute('data-mcp-icon-patched')) continue;
          const src = img.currentSrc || img.src || '';
          if (!src || src.startsWith('data:image/svg') || /\.svg(?:$|\?)/i.test(src) || src.includes('gstatic.com') || src.includes('127.0.0.1') || src.includes('localhost')) continue;
          if (!img.complete || img.naturalWidth < 380 || img.naturalHeight < 380) continue;
          if (img.naturalWidth === 0) continue;

          autoSavedCloudImgNodes.add(img);
          if (autoSavedCloudImgUrls.has(src)) continue;
          autoSavedCloudImgUrls.add(src);

          const altRaw = (img.getAttribute('alt') || 'gemini_img').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'gemini_img';
          const fileName = `${altRaw}_${Date.now()}.jpg`;

          if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
              type: 'MCP_SAVE_CLOUD_IMAGE',
              url: src,
              fileName,
              subdir: 'gemini_cloud_images'
            }, (res) => {
              if (res && res.ok && res.path) {
                img.setAttribute('data-mcp-local-saved-path', res.path);
                img.title = `Saved to Local PC: ${res.path}`;
                if (window._geminiRemoveCloudImgAfterSave === true) {
                  const badge = document.createElement('div');
                  badge.style.cssText = 'padding:10px 14px;margin:8px 0;border-radius:10px;background:#0f172a;border:1px solid #38bdf8;color:#e0f2fe;font-size:12px;font-family:monospace;display:inline-flex;align-items:center;gap:10px;cursor:pointer;';
                  badge.textContent = `✓ Downloaded to Local PC & Removed from Cloud View: ${res.path} (Click to Reveal in Explorer)`;
                  badge.onclick = () => {
                    chrome.runtime.sendMessage({ type: 'MCP_OPEN_LOCAL_FILE', path: res.path });
                  };
                  img.replaceWith(badge);
                }
              }
            });
          }
        }
      }
    } catch {}
  }

  let lastLoopRunAt = 0;
  async function loop() {
    if (isExtensionContextDead()) { try { iconObserver.disconnect(); } catch {} stop('Extension reloaded', false); return; }
    if (!active()) syncConversationContextOnUrlChange();
    const nowLoopMs = performance.now();
    const isHiddenTab = !isFixture && document.visibilityState === 'hidden';
    if (isHiddenTab && (nowLoopMs - lastLoopRunAt) < 4500) {
      return;
    }
    lastLoopRunAt = nowLoopMs;
    if (!isHiddenTab) {
      patchMcpConnectorIcons();
      hydrateAllResponses();
      autoSaveCloudImagesInDOM();
    }
    const lastResp = latestResponse();
    const currText = lastResp ? responseProgressSignature(lastResp) : '';
    if (currText !== lastObservedRespText) {
      lastObservedRespText = currText;
      lastDomProgressAt = Date.now();
    }
    if (!isHiddenTab && lastResp) {
      if (blankThinkingBannerNodes.has(lastResp) && !isBlankFinishedThinkingResponse(lastResp)) {
        clearBlankThinkingBanner(lastResp);
      } else if (!generating() && !hasNewerUser(lastResp) && !blankThinkingBannerNodes.has(lastResp) && (Date.now() - lastDomProgressAt) >= BLANK_THINKING_QUIET_MS && isBlankFinishedThinkingResponse(lastResp)) {
        const revealRes = revealTrueResponseFromFinishedThinking(lastResp, { allowReload: true });
        if (!revealRes.revealed && !revealRes.reloaded) {
          flagBlankFinishedThinkingResponse(lastResp, {
            exhausted: processedResponses.has(lastResp) && consecutiveBlankThinking >= BLANK_THINKING_MAX_RETRIES,
            thoughtsExpanded: revealRes.thoughtsExpanded
          });
        }
      }
    }
    if (!active()) {
      if (!isFixture && window._geminiAutoPilotController === controller) void pollRemoteNudge(true);
      return;
    }
    if (busy) return;
    busy = true;
    try {
      if (!guard()) return;
      const handledAllow = await checkAllowButtons();
      if (!handledAllow && !pending) await pollRemoteNudge();
      if (!handledAllow && !pending) recoverStalledCheckpoint();
      if (!handledAllow && !pending) checkProceedPrompt();
    } finally {
      busy = false;
    }
  }

  let observerDebounceTimer = null;
  let observerPendingAdded = false;
  const iconObserver = new MutationObserver(mutations => {
    let shouldPatch = false;
    for (const m of mutations) {
      const tgt = m.target?.nodeType === Node.ELEMENT_NODE ? m.target : m.target?.parentElement;
      if (tgt?.closest?.('#gemini-autopilot-badge, .mcp-inline-media-card, .mcp-blank-thinking-banner, .mcp-reconnect-banner, #gemini-autopilot-popover')) continue;
      if (m.addedNodes && m.addedNodes.length) { invalidateCachedDocRoots(); shouldPatch = true; observerPendingAdded = true; break; }
      if (m.type === 'attributes' && m.target && m.target.tagName === 'IMG') {
        const s = m.target.getAttribute('src') || '';
        if (!ALL_MCP_ICON_URIS.has(s)) { shouldPatch = true; break; }
      }
    }
    if (!shouldPatch || observerDebounceTimer) return;
    observerDebounceTimer = setTimeout(() => {
      observerDebounceTimer = null;
      const hadAdded = observerPendingAdded;
      observerPendingAdded = false;
      if (!isFixture && document.visibilityState === 'hidden') {
        if (hadAdded && window._geminiAutoPilotController === controller && active() && !busy && !pending) {
          void loop();
        }
        return;
      }
      if (hadAdded && !isFixture && window._geminiAutoPilotController === controller && active() && !busy && !pending) {
        void loop();
      } else {
        patchMcpConnectorIcons();
        if (hadAdded) {
          hydrateAllResponses();
          if (!isFixture && window._geminiAutoPilotController === controller) void pollRemoteNudge(true);
        }
      }
    }, isFixture ? 30 : 120);
  });
  iconObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  window._geminiMcpIconObserver = iconObserver;

  function purgeTabMemoryCaches({ includeWebGl = false } = {}) {
    const freedDataUriEntries = mediaDataUriCache.size;
    const freedChars = mediaDataUriTotalChars;
    mediaDataUriCache.clear();
    mediaDataUriTotalChars = 0;
    for (const [, entry] of mediaByPathCache) {
      if (entry && typeof entry === 'object') entry.dataUri = null;
    }
    let revokedBlobs = 0;
    for (const [bKey, bUrl] of [...mediaBlobUrlCache.entries()]) {
      if (!isBlobUrlReferencedInDom(bUrl)) {
        try { URL.revokeObjectURL(bUrl); revokedBlobs++; } catch {}
        mediaBlobUrlCache.delete(bKey);
      }
    }
    try {
      for (const a of document.querySelectorAll('a.mcp-open-full-link, a.mcp-download-link')) {
        delete a._mcpDataUri;
        if (typeof a.href === 'string' && a.href.startsWith('data:')) {
          const card = a.closest('.mcp-inline-media-card');
          const rawSrc = card?.getAttribute('data-media-src') || card?.getAttribute('data-media-key') || '';
          const safeHref = toGuiMediaUrl(rawSrc) || '';
          if (safeHref) a.href = safeHref;
        }
      }
    } catch {}
    let releasedWebGl = 0;
    if (includeWebGl && Array.isArray(window.__mcpActiveWebGlEntries)) {
      for (let i = window.__mcpActiveWebGlEntries.length - 1; i >= 0; i--) {
        const entry = window.__mcpActiveWebGlEntries[i];
        if (!entry?.canvas?.isConnected || !entry?.state?.inViewport || document.visibilityState === 'hidden') {
          window.__mcpActiveWebGlEntries.splice(i, 1);
          if (entry?.gl) {
            try { entry.state.demotedTo2d = true; entry.gl.getExtension('WEBGL_lose_context')?.loseContext(); releasedWebGl++; } catch {}
            entry.gl = null;
          }
        }
      }
    }
    if (autoSavedCloudImgUrls.size > 64) autoSavedCloudImgUrls.clear();
    return { ok: true, freedDataUriEntries, freedChars, revokedBlobs, releasedWebGl };
  }

  let hiddenPurgeTimer = null;
  document.addEventListener('visibilitychange', () => {
    if (hiddenPurgeTimer) { clearTimeout(hiddenPurgeTimer); hiddenPurgeTimer = null; }
    if (!isFixture && document.visibilityState === 'hidden') {
      hiddenPurgeTimer = setTimeout(() => {
        hiddenPurgeTimer = null;
        if (document.visibilityState === 'hidden' && !generating() && !pending) {
          purgeTabMemoryCaches({ includeWebGl: true });
        }
      }, 45000);
    }
  });

  const controller = {
    stop,
    resume,
    forceProceed,
    purgeTabMemoryCaches,
    detectActiveConnector,
    detectActiveConnectors,
    detectConversationConnectorsStrict,
    getConversationId,
    inferConversationWorkspace,
    canAcceptRemoteNudge,
    canAcceptScheduledRun,
    deliverDueScheduledRuns,
    pollRemoteNudge,
    checkProceedPrompt,
    isEstablishedConversationTab,
    isComposerBusyWithUser: () => composerBusyWithUser(findPromptEditor()),
    buildAnnotatedCompositePng,
    attachInteractiveAnnotatorToCard,
    dispatchAnnotationToCloudAgent,
    ensureMcpMentions,
    cleanupEditorMentions,
    getEditorMentionCards,
    hydrateMediaInResponse,
    hydrateAllResponses,
    applyRecentMediaFromBridge,
    expandCollapsedToolDrawers,
    refreshReusedAllowButtons,
    recoverStalledCheckpoint,
    isBlankFinishedThinkingResponse,
    flagBlankFinishedThinkingResponse,
    revealTrueResponseFromFinishedThinking,
    clearBlankThinkingBanner,
    patchMcpConnectorIcons,
    sandboxRpc,
    delayHistory,
    nextActionDelayMs,
    nextApprovalDelayMs,
    iconDataUri: MCP_PC_ICON_DATA_URI,
    extVersion: EXT_VERSION,
    mcpIconWatcherVersion: 79,
    mcpWhiteScreenGuard: 2,
    mcpBlankThinkingGuard: 2,
    mcpIsolationGuard: 3,
    mcpAnnotationGuard: 1,
    mcpSchedulerGuard: 1,
    mcpUnifiedControlGuard: 1
  };
  window._geminiAutoPilotController = controller;
  window._geminiAutoPilotInterval = setInterval(loop, isFixture ? 1000 : 800);
  function onCrossWorldStop(e) {
    if (e?.detail?.instanceId && e.detail.instanceId !== instanceId) {
      stop('Superseded by newer Auto-Pilot instance', true);
      document.removeEventListener('gemini-autopilot-stop-others', onCrossWorldStop);
    }
  }
  document.addEventListener('gemini-autopilot-stop-others', onCrossWorldStop);
  document.addEventListener('input', onUserInput, true);
  document.addEventListener('keydown', onUserSubmitKey, true);
  document.addEventListener('click', onUserSubmitClick, true);
  preseedSettledResponsesAtBoot();
  void loop();
  console.log('[Auto-Pilot v6.3] Zero-Click Always-Allow + O(1) Engine + Inline Local Media Renderer Active.');

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.target !== 'MCP_POPUP_CONTROL') return false;
      if (msg.action === 'status') {
        const ed = findPromptEditor();
        sendResponse({
          ok: true,
          active: active(),
          version: EXT_VERSION,
          connectors: detectActiveConnectors(),
          approvedCount,
          proceededCount,
          generating: generating(),
          hasEditor: Boolean(ed),
          attachedCards: ed ? getEditorMentionCards(ed).map(c => canonicalConnectorLabel(c.textContent)) : []
        });
        return false;
      }
      if (msg.action === 'resume') {
        resume('Resumed from toolbar popup');
        sendResponse({ ok: true, active: active() });
        return false;
      }
      if (msg.action === 'pause') {
        stop('Paused from toolbar popup', false);
        sendResponse({ ok: true, active: active() });
        return false;
      }
      if (msg.action === 'purge_memory') {
        const isGen = generating();
        const isPend = Boolean(pending);
        const res = purgeTabMemoryCaches({ includeWebGl: !isGen && !isPend });
        sendResponse({
          ...res,
          generating: isGen,
          pending: isPend,
          hasDraft: composerBusyWithUser(findPromptEditor()),
          hasAllowButton: Boolean(findAllowTarget())
        });
        return false;
      }
      if (msg.action === 'tag_now') {
        const ed = findPromptEditor();
        const conns = Array.isArray(msg.connectors) && msg.connectors.length ? msg.connectors : detectActiveConnectors();
        if (!ed) {
          sendResponse({ ok: false, error: 'Open a Gemini chat box first' });
          return false;
        }
        ensureMcpMentions(ed, conns).then(updated => {
          const cards = updated ? getEditorMentionCards(updated).map(c => canonicalConnectorLabel(c.textContent)) : [];
          sendResponse({ ok: true, attachedCards: cards });
        }).catch(err => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      return false;
    });
  }

  // === Silent Virtual Desktop / Second-Screen Cloud Swarm RPC Bridge ===
  function detectActiveGeminiModelLabel() {
    const selectors = [
      'bard-mode-switcher button',
      '[data-test-id*="bard-mode"] button',
      '[data-test-id*="model-selector"]',
      '[data-test-id*="mode-switcher"]',
      'button[aria-label*="model" i]',
      'button[aria-label*="mode" i]',
      'button[aria-haspopup="menu"]'
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length <= 48 && /\b(?:gemini|flash|fast|pro|thinking|hydrogen|carbon|neon|argon|ultra|2\.5|2\.0|3\.0|4)\b/i.test(txt)) {
          return { button: el, label: txt };
        }
      }
    }
    return { button: null, label: '' };
  }

  async function selectGeminiModelTierDom(requestedTier = 'hydrogen') {
    const tier = String(requestedTier || 'hydrogen').toLowerCase();
    const targetRe = tier === 'carbon'
      ? /\b(?:carbon|thinking|pro|deep|ultra|advanced)\b/i
      : /\b(?:hydrogen|fast|flash)\b/i;
    const found = detectActiveGeminiModelLabel();
    if (!found.button) {
      return { ok: false, tier, previousLabel: '', selectedLabel: '', reason: 'model_switcher_not_found' };
    }
    if (targetRe.test(found.label)) {
      return { ok: true, tier, alreadySelected: true, previousLabel: found.label, selectedLabel: found.label };
    }
    found.button.click();
    await new Promise((r) => setTimeout(r, 320));
    const menuItems = Array.from(document.querySelectorAll(
      '[role="menuitem"], [role="menuitemradio"], [role="option"], .mat-mdc-menu-item, mat-option, .mdc-list-item'
    ));
    let bestItem = null;
    for (const item of menuItems) {
      const txt = (item.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && targetRe.test(txt)) {
        bestItem = item;
        if (tier === 'carbon' && /\bcarbon\b/i.test(txt)) break;
        if (tier === 'hydrogen' && /\bhydrogen\b/i.test(txt)) break;
      }
    }
    if (!bestItem) {
      document.body?.click?.();
      return { ok: false, tier, previousLabel: found.label, selectedLabel: found.label, reason: 'tier_option_not_in_menu' };
    }
    bestItem.click();
    await new Promise((r) => setTimeout(r, 260));
    const after = detectActiveGeminiModelLabel();
    return { ok: true, tier, alreadySelected: false, previousLabel: found.label, selectedLabel: after.label || (bestItem.textContent || '').trim() };
  }

  async function sandboxRpc(action, req = {}) {
    if (action === 'status') {
      const ed = findPromptEditor();
      const allResp = allResponses();
      const last = allResp.length ? allResp[allResp.length - 1] : null;
      const modelInfo = detectActiveGeminiModelLabel();
      const needsLogin = /\bSign in\b/i.test(document.title || '') ||
        location.hostname === 'accounts.google.com' ||
        Boolean(document.querySelector('a[href*="accounts.google.com/ServiceLogin"]'));
      return {
        ok: true,
        active: active(),
        generating: generating(),
        pending: Boolean(pending),
        approvedCount,
        proceededCount,
        hasEditor: Boolean(ed),
        needsLogin,
        activeModel: modelInfo.label,
        url: location.href,
        visibilityState: document.visibilityState,
        conversationId: getConversationId(location.href),
        connectors: detectActiveConnectors(),
        responseCount: allResp.length,
        lastResponse: last ? responseText(last).slice(-6000) : ''
      };
    }
    if (action === 'select_model') {
      return await selectGeminiModelTierDom(req.tier);
    }
    if (action === 'dispatch_prompt') {
      if (!active()) resume('Resumed by Silent Swarm Sandbox');
      if (req.tier) await selectGeminiModelTierDom(req.tier);
      const conns = Array.isArray(req.connectors) && req.connectors.length ? req.connectors : ['Local MCP'];
      const baselineCount = allResponses().length;
      const last = latestResponse();
      const baselineText = last ? responseText(last).slice(-6000) : '';
      const sent = await forceProceed('Cloud Swarm Dispatch', String(req.prompt || ''), conns, { automated: false });
      return {
        ok: sent,
        dispatched: sent,
        connectors: conns,
        activeModel: detectActiveGeminiModelLabel().label,
        baselineCount,
        baselineText
      };
    }
    if (action === 'new_chat') {
      purgeTabMemoryCaches({ includeWebGl: true });
      const newBtn = document.querySelector('a[href="/app"], [data-test-id*="new-chat"], button[aria-label*="New chat" i]');
      if (newBtn) newBtn.click();
      else location.href = 'https://gemini.google.com/app';
      return { ok: true };
    }
    return { ok: false, error: 'unknown_sandbox_rpc_action' };
  }

  // --- Unified Bottom-Right Control Popover (Anchored to #gemini-autopilot-badge: Auto-Pilot, Workspace Bind, Safety Mode, Live Steer & 1-Click Undo) ---
  function getAccountPrefixFromUrl() {
    const m = String(location.href || '').match(/^https:\/\/gemini\.google\.com(\/u\/\d+)\//i);
    return m ? m[1] : '/u/0';
  }
  function getGuiOriginFromNudge() {
    try { return new URL(NUDGE_URL).origin; } catch { return 'http://127.0.0.1:8788'; }
  }
  function positionUnifiedControlPopover() {
    const refs = unifiedPopoverRefs;
    const bg = document.getElementById('gemini-autopilot-badge');
    if (!refs || !bg) return;
    const r = bg.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const panelW = 316;
    const panelH = 212;
    const placeLeft = (r.left - panelW - 10) >= 8 || r.left >= (vw - r.right);
    if (placeLeft) {
      const rightPx = Math.max(8, Math.min(vw - panelW - 8, Math.round(vw - r.left + 8)));
      refs.host.style.right = `${rightPx}px`;
      refs.host.style.left = 'auto';
    } else {
      const leftPx = Math.max(8, Math.min(vw - panelW - 8, Math.round(r.right + 8)));
      refs.host.style.left = `${leftPx}px`;
      refs.host.style.right = 'auto';
    }
    if (r.top + (r.height / 2) > vh * 0.5) {
      const bottomPx = Math.max(8, Math.min(vh - panelH - 8, Math.round(vh - r.bottom)));
      refs.host.style.bottom = `${bottomPx}px`;
      refs.host.style.top = 'auto';
    } else {
      const topPx = Math.max(8, Math.min(vh - panelH - 8, Math.round(r.top)));
      refs.host.style.top = `${topPx}px`;
      refs.host.style.bottom = 'auto';
    }
  }
  function syncUnifiedPopoverAutoPilotState(statusSummary) {
    const refs = unifiedPopoverRefs;
    if (!refs) return;
    let isAct = true;
    try { isAct = active(); } catch {}
    if (refs.apToggleBtn) {
      refs.apToggleBtn.textContent = isAct ? '⏸ Pause' : '▶ Resume';
      refs.apToggleBtn.setAttribute('aria-pressed', isAct ? 'false' : 'true');
    }
    if (refs.apMeta) {
      refs.apMeta.textContent = statusSummary || `${isAct ? 'Auto-Pilot ON' : 'Auto-Pilot Paused'} · ${approvedCount} ok · ${proceededCount} nudged`;
    }
  }
  function setUnifiedControlPopoverOpen(nextOpen) {
    const refs = ensureUnifiedControlPopover();
    if (!refs) return;
    unifiedPopoverOpen = Boolean(nextOpen);
    refs.host.style.display = unifiedPopoverOpen ? 'block' : 'none';
    const bg = document.getElementById('gemini-autopilot-badge');
    if (bg) bg.setAttribute('aria-expanded', unifiedPopoverOpen ? 'true' : 'false');
    if (unifiedPopoverOpen) {
      positionUnifiedControlPopover();
      syncUnifiedPopoverAutoPilotState();
    }
  }
  function toggleUnifiedControlPopover() {
    setUnifiedControlPopoverOpen(!unifiedPopoverOpen);
  }
  function ensureUnifiedControlPopover() {
    if (unifiedPopoverRefs || typeof document === 'undefined' || !document.body || isFixture) return unifiedPopoverRefs;
    document.getElementById('glb-tm-shadow-host')?.remove();
    document.getElementById('gemini-autopilot-popover')?.remove();
    const host = document.createElement('div');
    if (!host || typeof host.attachShadow !== 'function') return null;
    host.id = 'gemini-autopilot-popover';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-label', 'Computer MCP Control Panel');
    host.style.cssText = 'display:none;position:fixed;right:72px;bottom:14px;z-index:2147483640;contain:layout paint;font-family:system-ui,-apple-system,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });
    const mk = (tag, props = {}, children = []) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k === 'style') node.style.cssText = v;
        else if (k.startsWith('aria-') || k === 'for' || k === 'role' || k === 'maxlength' || k === 'placeholder') node.setAttribute(k, String(v));
        else node[k] = v;
      }
      for (const ch of children) {
        if (ch) node.appendChild(ch);
      }
      return node;
    };
    const styleNode = mk('style', {
      textContent: [
        ':host{all:initial;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#f8fafc;}',
        '.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}',
        '.wrap{background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:12px;box-shadow:0 12px 28px rgba(2,6,23,.48);padding:10px 12px;font-size:12px;width:308px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;}',
        '.bar{display:flex;align-items:center;gap:6px;justify-content:space-between;}',
        '.title-grp{display:flex;align-items:center;gap:6px;min-width:0;flex:1;}',
        '.dot{width:8px;height:8px;border-radius:50%;background:#10b981;flex:none;}',
        '.lbl{font-weight:700;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#f8fafc;}',
        '.ap-strip{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;background:#1e293b;border:1px solid #334155;border-radius:8px;}',
        '.ap-meta{font-size:11.5px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;font-variant-numeric:tabular-nums;}',
        '.sec{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid #1e293b;}',
        '.row{display:flex;gap:6px;align-items:center;}',
        'button{cursor:pointer;border:1px solid #475569;border-radius:7px;padding:4px 9px;font-size:11.5px;font-weight:600;background:#1e293b;color:#f8fafc;line-height:1.25;transition:background-color 150ms cubic-bezier(0.16,1,0.3,1),border-color 150ms cubic-bezier(0.16,1,0.3,1);}',
        'button:hover{background:#334155;}',
        'button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #60a5fa;outline-offset:1px;}',
        'button.primary{background:#1D4ED8;border-color:#1E40AF;color:#FFFFFF;text-shadow:0 1px 2px rgba(15,23,42,0.45);}',
        'button.primary:hover{background:#1E40AF;}',
        'button.undo{background:#B91C1C;border-color:#DC2626;color:#FFFFFF;text-shadow:0 1px 2px rgba(15,23,42,0.45);}',
        'button.undo:hover{background:#991B1B;}',
        'button.ghost{padding:3px 7px;background:transparent;border-color:#334155;color:#cbd5e1;}',
        'button.ghost:hover{background:#1e293b;color:#ffffff;}',
        'select,input{background:#f8fafc;color:#0f172a;border:1px solid #94a3b8;border-radius:6px;padding:4px 6px;font-size:11.5px;flex:1;min-width:0;line-height:1.25;}',
        '.foot{display:flex;gap:6px;align-items:center;justify-content:space-between;padding-top:4px;border-top:1px solid #1e293b;}',
        '.msg{font-size:11px;color:#93c5fd;min-height:14px;word-break:break-word;flex:1;text-align:right;}'
      ].join('')
    });

    const dot = mk('span', { className: 'dot', id: 'dot' });
    const lbl = mk('span', { className: 'lbl', id: 'lbl', textContent: 'MCP · mcp · inherit' });
    const undoBtn = mk('button', { type: 'button', className: 'undo', id: 'undoBtn', 'aria-label': 'Undo latest conversation turn', title: 'Conversation-safe 1-Click Undo (preserves concurrent chats)', textContent: 'Undo' });
    const closeBtn = mk('button', { type: 'button', className: 'ghost', id: 'closeBtn', 'aria-label': 'Close control panel', title: 'Close panel (Esc)', textContent: '✕' });
    const bar = mk('div', { className: 'bar' }, [mk('div', { className: 'title-grp' }, [dot, lbl]), undoBtn, closeBtn]);

    const apMeta = mk('span', { className: 'ap-meta', id: 'apMeta', textContent: 'Auto-Pilot ON' });
    const apToggleBtn = mk('button', { type: 'button', id: 'apToggleBtn', 'aria-label': 'Pause or resume Auto-Pilot', textContent: '⏸ Pause' });
    const nudgeBtn = mk('button', { type: 'button', className: 'primary', id: 'nudgeBtn', 'aria-label': 'Approve waiting card or nudge', textContent: 'Nudge' });
    const apStrip = mk('div', { className: 'ap-strip' }, [apMeta, apToggleBtn, nudgeBtn]);

    const wsSel = mk('select', { id: 'wsSel', 'aria-label': 'Shared Project Workspace', title: 'Shared Project Binding (many-to-one)' });
    const modeSel = mk('select', { id: 'modeSel', 'aria-label': 'Per-Chat Safety Mode', title: 'Per-Chat Safety Mode' }, [
      mk('option', { value: 'inherit', textContent: 'inherit' }),
      mk('option', { value: 'read_only', textContent: 'read_only' }),
      mk('option', { value: 'ask', textContent: 'ask' }),
      mk('option', { value: 'paused', textContent: 'paused' })
    ]);
    const bindBtn = mk('button', { type: 'button', className: 'primary', id: 'bindBtn', textContent: 'Bind' });
    const rowBind = mk('div', { className: 'row' }, [
      mk('label', { className: 'sr-only', for: 'wsSel', textContent: 'Shared Project Workspace' }),
      wsSel,
      mk('label', { className: 'sr-only', for: 'modeSel', textContent: 'Per-Chat Safety Mode' }),
      modeSel,
      bindBtn
    ]);

    const steerInp = mk('input', { id: 'steerInp', 'aria-label': 'Mid-turn steer note', placeholder: 'Mid-turn steer note...', maxlength: '500' });
    const scopeSel = mk('select', { id: 'scopeSel', 'aria-label': 'Steer target scope', style: 'max-width:90px' }, [
      mk('option', { value: 'conversation', textContent: 'This Chat' }),
      mk('option', { value: 'workspace', textContent: 'Shared Proj' })
    ]);
    const steerBtn = mk('button', { type: 'button', className: 'primary', id: 'steerBtn', textContent: 'Steer' });
    const rowSteer = mk('div', { className: 'row' }, [
      mk('label', { className: 'sr-only', for: 'steerInp', textContent: 'Mid-turn steer note' }),
      steerInp,
      mk('label', { className: 'sr-only', for: 'scopeSel', textContent: 'Steer target scope' }),
      scopeSel,
      steerBtn
    ]);

    const sec = mk('div', { className: 'sec' }, [rowBind, rowSteer]);
    const rebindBtn = mk('button', { type: 'button', id: 'rebindBtn', title: 'Rebind session after temporary Quick-Tunnel restart', textContent: 'Rebind Tunnel' });
    const msg = mk('span', { className: 'msg', id: 'msg', role: 'status', 'aria-live': 'polite' });
    const foot = mk('div', { className: 'foot' }, [rebindBtn, msg]);

    const wrap = mk('div', { className: 'wrap' }, [bar, apStrip, sec, foot]);
    shadow.appendChild(styleNode);
    shadow.appendChild(wrap);
    document.body.appendChild(host);
    const refs = {
      host, shadow,
      dot, lbl,
      undoBtn, closeBtn,
      apMeta, apToggleBtn, nudgeBtn,
      wsSel, modeSel, bindBtn,
      steerInp, scopeSel, steerBtn,
      rebindBtn, msg
    };
    const setMsg = (txt) => { if (refs.msg) refs.msg.textContent = String(txt || '').slice(0, 110); };
    const postPill = async (p, body) => {
      const guiOrigin = getGuiOriginFromNudge();
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        try {
          const bgRes = await new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({ type: 'MCP_PILL_ACTION', guiOrigin, endpoint: p, method: 'POST', payload: body }, (resp) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
              else resolve(resp);
            });
          });
          if (bgRes && typeof bgRes === 'object') return bgRes;
        } catch {}
      }
      const r = await fetch(guiOrigin + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MCP-Extension': '1' },
        body: JSON.stringify(body)
      });
      return await r.json();
    };
    refs.closeBtn.addEventListener('click', () => setUnifiedControlPopoverOpen(false));
    refs.apToggleBtn.addEventListener('click', () => {
      if (active()) {
        stop('Paused from control panel', false);
        setMsg('Auto-Pilot paused');
      } else {
        resume('Resumed from control panel');
        setMsg('Auto-Pilot active');
      }
    });
    refs.nudgeBtn.addEventListener('click', () => {
      triggerManualForceNudge();
      setMsg('Triggered Allow / Proceed check');
    });
    refs.bindBtn.addEventListener('click', async () => {
      const convId = getConversationId(location.href);
      if (!convId || convId === 'root') { setMsg('Open a chat turn first'); return; }
      try {
        const out = await postPill('/api/autopilot/bind', { conversationId: convId, account: getAccountPrefixFromUrl(), workspace: refs.wsSel.value, mode: refs.modeSel.value, title: document.title || '' });
        setMsg(out.ok ? `Bound -> ${out.binding.workspace} (${out.binding.mode})` : (out.error || 'Bind failed'));
      } catch (e) { setMsg(e.message); }
    });
    const submitSteer = async () => {
      const text = refs.steerInp.value.trim();
      if (!text) return;
      try {
        const out = await postPill('/api/autopilot/steer', { text, scope: refs.scopeSel.value, conversationId: getConversationId(location.href), account: getAccountPrefixFromUrl(), workspace: refs.wsSel.value });
        if (out.ok) { refs.steerInp.value = ''; setMsg('Queued for next tool turn'); } else setMsg(out.error || 'Steer failed');
      } catch (e) { setMsg(e.message); }
    };
    refs.steerBtn.addEventListener('click', submitSteer);
    refs.steerInp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        setUnifiedControlPopoverOpen(false);
        return;
      }
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void submitSteer();
      }
    });
    refs.steerInp.addEventListener('keyup', (ev) => ev.stopPropagation());
    refs.steerInp.addEventListener('input', (ev) => ev.stopPropagation());
    refs.undoBtn.addEventListener('click', async () => {
      const convId = getConversationId(location.href);
      try {
        const out = await postPill('/api/autopilot/undo', { conversationId: convId === 'root' ? '' : convId, account: getAccountPrefixFromUrl(), workspace: refs.wsSel.value || '', mode: 'conversation_safe' });
        setMsg(out.ok ? `Undid ${out.undoneTurnId} (${(out.restored || []).length + (out.trashed || []).length} file(s))` : (out.error || 'Nothing to undo'));
      } catch (e) { setMsg(e.message); }
    });
    refs.rebindBtn.addEventListener('click', async () => {
      try {
        const out = await postPill('/api/autopilot/rebind', { conversationId: getConversationId(location.href), account: getAccountPrefixFromUrl(), workspace: refs.wsSel.value, mode: refs.modeSel.value });
        setMsg(out.ok ? `Rebound (${out.reboundCount}) -> ${out.activeOrigin || 'active'}` : (out.error || 'Rebind failed'));
      } catch (e) { setMsg(e.message); }
    });
    const onDocKeydown = (ev) => {
      if (unifiedPopoverOpen && ev.key === 'Escape') setUnifiedControlPopoverOpen(false);
    };
    const onDocPointerdown = (ev) => {
      if (!unifiedPopoverOpen) return;
      const t = ev.target;
      const evPath = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
      if (t === host || t === badge || badge.contains?.(t) || host.contains?.(t) || evPath.includes(host) || evPath.includes(badge)) return;
      setUnifiedControlPopoverOpen(false);
    };
    const onWinResize = () => {
      if (unifiedPopoverOpen) positionUnifiedControlPopover();
    };
    document.addEventListener('keydown', onDocKeydown);
    document.addEventListener('pointerdown', onDocPointerdown);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', onWinResize);
    }
    refs.cleanup = () => {
      if (typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', onDocKeydown);
        document.removeEventListener('pointerdown', onDocPointerdown);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onWinResize);
      }
    };
    unifiedPopoverRefs = refs;
    syncUnifiedPopoverAutoPilotState();
    return refs;
  }

  function syncGlbShadowControlPill(data) {
    const refs = ensureUnifiedControlPopover();
    if (!refs || !data) return;
    const roots = data.workspaceRoots && typeof data.workspaceRoots === 'object' ? Object.keys(data.workspaceRoots) : [data.activeWorkspace || 'mcp'];
    const curOpts = Array.from(refs.wsSel.options).map((o) => o.value).join(',');
    if (curOpts !== roots.join(',')) {
      const prev = refs.wsSel.value;
      if (typeof refs.wsSel.replaceChildren === 'function') refs.wsSel.replaceChildren();
      else {
        while (refs.wsSel.firstChild) refs.wsSel.removeChild(refs.wsSel.firstChild);
      }
      for (const k of roots) {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = k;
        refs.wsSel.appendChild(opt);
      }
      if (prev && roots.includes(prev)) refs.wsSel.value = prev;
    }
    const b = data.conversationBinding;
    const effWs = b?.workspace || data.activeWorkspace || 'mcp';
    const effMode = b?.mode || 'inherit';
    if (!refs.shadow.activeElement) {
      if (roots.includes(effWs)) refs.wsSel.value = effWs;
      refs.modeSel.value = effMode;
    }
    refs.lbl.textContent = `MCP ${shortConn()} · ${effWs} · ${effMode}`;
    const dotColor = effMode === 'paused' ? '#f59e0b' : (effMode === 'read_only' ? '#38bdf8' : (effMode === 'ask' ? '#eab308' : '#10b981'));
    refs.dot.style.background = dotColor;
    const badgeDot = document.getElementById('gemini-autopilot-mode-dot');
    if (badgeDot) badgeDot.style.background = dotColor;
    if (data.latestUndoableTurn?.turnId) {
      refs.undoBtn.title = `Undo ${data.latestUndoableTurn.turnId}: ${data.latestUndoableTurn.summary || ''}`;
    }
    syncUnifiedPopoverAutoPilotState();
  }

  if (!isFixture) ensureUnifiedControlPopover();
})();
