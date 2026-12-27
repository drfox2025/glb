// Smart Planner v3.1 — Closed-Loop Per-Chat Skill Modulator, Weighted Multi-Signal Scorer, Phase Gate Promoter & Outcome Priors.
import fs from 'node:fs';
import path from 'node:path';

export const ALWAYS_ON_SMART_PLANNER_META = Object.freeze({
  name: 'smart-planner',
  version: '3.1',
  mode: 'closed-loop-modulator',
  alwaysOn: true,
  autoLoaded: true
});

export const CLOUD_GEMINI_USER_SKILLS = new Set([
  '2d-to-3d',
  'archify',
  'book-continuity-ledger',
  'building-data-apps',
  'collect',
  'curriculumn-skill-sce-system',
  'dual-harness-sync',
  'font-designer',
  'gemini-api-dev',
  'gemini-live-api-dev',
  'gemini-omni-flash-api',
  'genomics',
  'goal',
  'graph-statistics',
  'gromacs',
  'gromacs-audit',
  'gromacs-colab',
  'jev-notary',
  'local-workspace',
  'logo-designer',
  'luan-giai-dau-so',
  'migrate-agent-settings',
  'minimax-h3-director',
  'painting',
  'personaloop',
  'personaloop-artist',
  'personaloop-gamer',
  'personaloop-officer',
  'personaloop-testing-agent',
  'photomanip',
  'ponytail',
  'research-co-writer',
  'sce',
  'scientific-review',
  'scientific-writing',
  'smart-planner',
  'smartdocs-manuscript',
  'ui-ux-design',
  'vectorart',
  'visual-eval',
  'voice-director',
  'vpa',
  'web-perf'
]);

export const VERIFICATION_GATE_SKILLS = new Set([
  'visual-eval',
  'jev-notary',
  'web-perf',
  'personaloop',
  'personaloop-gamer',
  'personaloop-officer',
  'personaloop-artist',
  'personaloop-testing-agent',
  'audit-article-jev'
]);

export const SKILL_MICRO_DIRECTIVES = Object.freeze({
  'local-workspace': 'Execute continuously via batch_action/read_files with explicit workspace, single-tag cross-node calls, and bare [LOCAL_MEDIA:...] lines.',
  ponytail: 'Apply 7-rung YAGNI minimal-diff RED->GREEN TDD (<250 LOC), python -P isolation, redact-safe fixtures, and delete temp scripts before Jev.',
  'sdd-swarm': 'Isolate >=250 LOC lanes in .worktrees/, enforce file-backed SDD briefs, flat-window state compaction, and cross-model @verifier review.',
  goal: 'Run 3-tier Auto-Oracle test-until-pass PDCA loop inside isolated sandbox before Jev Notary Ed25519 attestation.',
  'ui-ux-design': 'Run pre-edit triage, enforce intentional high-contrast primary buttons (never forced plain B&W), uncluttered hierarchy, and 42-rule anti-slop lint.',
  'visual-eval': 'Run Two-Tier overview + 1:1 ROI inspection and pass commercial visual gate (>=92/100 UI/art, >=9.6/10 manuscript figures) before delivery.',
  'jev-notary': 'Unlink temporary helper scripts first, then verify/attest modified code or manuscript files via Jev Notary (:11436 Ed25519 + live disk SHA-256).',
  'web-perf': 'Capture Playwright LCP/CLS/INP Web Vitals and synthetic pointer-scrub trace; verify zero layout-thrash regressions.',
  threejs: 'Cap concurrent WebGL contexts <=4, dispose geometries/materials/textures on unmount, and verify .glb render via visual-eval.',
  'game-character': 'Follow Two-Phase Faction-First pipeline (white-BG front lineup gate -> Qwen turnaround + 3D/rigging on @Local MCP 2 -> Cycles NPR strips).',
  blender: 'Route heavy Blender/Cycles jobs to @Local MCP 2 (RTX 4060 Ti 16GB), enforce pure-quad topology, and verify via blender_qa_oracle + visual-eval.',
  rigging: 'Route Blender rigging to @Local MCP 2, enforce 83-bone + 52-ARKit hierarchy, HardArmor 0.000mm Kabsch lock, and 3x3 ROM deformation audit.',
  '2d-to-3d': 'Route Hunyuan3D/Blender steps to @Local MCP 2, separate Track M sub-assets on #7C7C7C matte BG, and pass 3D/visual QA gates.',
  gromacs: 'Verify force-field comb-rule/nrexcl, equilibrate NVT->NPT before production, preserve binary .xtc/.edr provenance, and pair with gromacs-audit.',
  'gromacs-audit': 'Audit LIVE-COMS equilibration, thermodynamic drift, WHAM histogram overlap, Chodera block-averaged SEMs, and raw-to-text concordance.',
  sce: 'Enforce OBE PEO->PLO->CLO constructive alignment, monotonic I->P->M Bloom progression, and exact BM05/BM06 credit & weight conservation.',
  'curriculumn-skill-sce-system': 'Preserve ToolAddSubject 11-module atomic schema, FNV-1a CourseID sanitization, NFC strictNameMatch, and resolvePpcLevel invariants.'
});

export const SMART_PLANNER_PURPOSE_INDEX = Object.freeze({
  'smart-planner': { category: 'coding-mcp', chainsTo: ['local-workspace', 'ponytail', 'visual-eval'], purpose: 'Closed-loop per-chat skill modulator, weighted multi-signal scorer, phase gate promoter, and cold-skill evictor' },
  'local-workspace': { category: 'coding-mcp', chainsTo: ['ponytail', 'visual-eval', 'ecosystem-toolkit', 'colab-resources'], purpose: 'Computer MCP multi-node workspace routing, TokenEconomizer, Vision Engine v2.0 Two-Tier 4K/8K media inspection & read-only mounts, warm kernels, redactor guard, and [LOCAL_MEDIA] delivery' },
  'colab-resources': { category: 'coding-mcp', chainsTo: ['local-workspace', 'visual-eval', '2d-to-3d'], purpose: 'Secured Google Colab L4 cloud-GPU workflow for Qwen-Image-2.1-Turbo (8-step BF16 T2I, RGBA cutouts, multi-ref editing), Muse-Glimmer-1.5-30B (131k context), and warm-RAM Hunyuan3D-2/2mv across dual nodes' },
  'ecosystem-toolkit': { category: 'coding-mcp', chainsTo: ['local-workspace', 'ponytail'], purpose: 'v8.0 complementary toolkit: agent-desktop headless UI, agent-browser & chrome-devtools debugging, sg/ast-grep structural refactor, rtk CLI compression, egress-proxy phantom-token firewall, and provenance recipes' },
  'mcp-hq-triage': { category: 'coding-mcp', chainsTo: ['local-workspace', 'ponytail'], purpose: 'Rapid multi-node Computer MCP server diagnostics, tunnel/daemon health triage, and live peer recovery across primary, peer, and mobile MCP nodes' },
  'computer-control': { category: 'coding-mcp', chainsTo: ['local-workspace'], purpose: 'Lightweight Windows PC control, printer/queue management, zero-token file transfer (copy/move/Taildrop/HTTP), and host disk/process maintenance' },
  'cloud-swarm-sandbox': { category: 'coding-mcp', chainsTo: ['sdd-swarm', 'local-workspace'], purpose: 'Isolated Win32 Virtual Desktop (CreateDesktopW) and second-screen browser sandbox for background multi-agent browser/UI automation without stealing user focus' },
  'cloud-vm-turbo': { category: 'coding-mcp', chainsTo: ['ponytail'], purpose: 'Cloud Debian VM & multi-core sandbox acceleration via OpenBLAS/OpenMP thread pinning and /dev/shm tmpfs RAM-disk scratch execution' },
  'migrate-agent-settings': { category: 'coding-mcp', chainsTo: ['local-workspace'], purpose: 'Migrate MCP servers, skills, slash commands, subagents, and config files from Claude Code, Codex, Cursor, or Gemini CLI into unified plugins' },
  ponytail: { category: 'coding-mcp', chainsTo: ['jev-notary', 'local-workspace'], purpose: 'Minimal-diff YAGNI, root-cause debugging, accessible button contrast lock, and RED-GREEN TDD for <250 LOC tasks' },
  goal: { category: 'coding-mcp', chainsTo: ['ponytail', 'local-workspace'], purpose: '3-tier oracle test-until-pass PDCA loop -> minimal-diff YAGNI & Jev Notary Ed25519 attestation' },
  'sdd-swarm': { category: 'coding-mcp', chainsTo: ['ponytail', 'local-workspace', 'jev-notary'], purpose: 'Disjoint worktree lanes + file-backed SDD briefs + Fable 5.2 flat-window state -> cross-model @verifier & Jev Notary for >=250 LOC multi-file builds' },
  'dual-harness-sync': { category: 'coding-mcp', chainsTo: ['local-workspace'], purpose: 'Shared-workspace file-claim locking and handoffs between Antigravity Local and Cloud Gemini' },
  archify: { category: 'coding-mcp', chainsTo: ['ponytail', 'local-workspace'], purpose: 'Cross-file/SQL/.env blast-radius knowledge graph, interactive HTML explorer, and NotebookLM architecture sync' },
  'jev-notary': { category: 'coding-mcp', chainsTo: ['local-workspace'], purpose: 'Out-of-process Ed25519 + live disk SHA-256 cryptographic attestation (:11436) for code and manuscripts' },
  'gemini-api-dev': { category: 'coding-mcp', chainsTo: ['ponytail'], purpose: 'Official google-genai / @google/genai SDK integration for Gemini text, multimodal, structured output, tool calling, and background research in Python/TypeScript' },
  'gemini-live-api-dev': { category: 'coding-mcp', chainsTo: ['gemini-api-dev', 'ponytail'], purpose: 'Real-time bidirectional WebSocket audio/video/text streaming, VAD, ephemeral tokens, and function calling with the Gemini Live API' },
  'gemini-omni-flash-api': { category: 'video-multimodal-qa', chainsTo: ['gemini-api-dev', 'video-engineering'], purpose: 'Generative video editing, image/frame-to-video, transitions, and extensions using Gemini Omni 1.1 Flash via google-genai SDK + FFmpeg pre-processing' },
  'gemini-api-cli': { category: 'coding-mcp', chainsTo: ['local-workspace'], purpose: 'Shell-level Gemini API CLI workflows for media generation, YouTube/file inspection, and batch multimodal automation' },
  'gemini-embeddings-rag': { category: 'coding-mcp', chainsTo: ['gemini-api-dev', 'ponytail'], purpose: 'Retrieval-Augmented Generation (RAG), embedding generation, chunking, and vector store search with the Gemini API' },
  'building-data-apps': { category: 'coding-mcp', chainsTo: ['ui-ux-design', 'ponytail'], purpose: 'Interactive React + Vite or Streamlit data dashboards and Gemini Data Analytics chat-with-your-data UIs backed by BigQuery/GCP' },
  'gemini-decision': { category: 'video-multimodal-qa', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Zero-output-token Gemini Decision 2 (gemini-decision-2) source validation, full-res media tie-breaking, A/B ranking, and live SHA-256 visual/code QA' },
  threejs: { category: '3d-character-game', chainsTo: ['visual-eval', 'game-engineer', 'blender'], purpose: 'Three.js WebGL2/WebGPU 3D viewers, procedural/SDF geometry, custom GLSL/TSL shaders, lighting, post-processing, and interactive browser 3D scenes' },
  'genie-4-live-world': { category: '3d-character-game', chainsTo: ['game-engineer', 'threejs'], purpose: 'Real-time interactive 3D world generation and live simulation streaming apps built on Genie 4 (models/genie-4)' },
  'game-character': { category: '3d-character-game', chainsTo: ['visual-eval', 'blender', 'rigging'], purpose: 'Two-Phase Faction-First 2.5D character & sprite-strip production (white-BG front lineup + human gate -> Qwen turnaround + 3D + Rigging v3.1 + Cycles NPR strips + mobile atlas)' },
  blender: { category: '3d-character-game', chainsTo: ['rigging', '3D-texture', 'visual-eval'], purpose: 'Blender 4.x/5.2/5.3 bpy & Blender MCP (:9876) toolkit for MPFB2/CharMorph humans, pure-quad retopo, UVs, hair/XPBD cloth sim, cosmetics, GN, Cycles baking, and GLB/FBX/USD export' },
  'blender-sculpting': { category: '3d-character-game', chainsTo: ['blender', 'visual-eval'], purpose: 'Headless Blender 5.x radial-falloff/Laplacian Python vertex sculpting on pre-rigged FBX/character meshes without breaking existing UVs or bone weights' },
  rigging: { category: '3d-character-game', chainsTo: ['blender', 'visual-eval'], purpose: 'Autonomous 83-bone + 52-ARKit skeletal auto-rigging (v3.2, Blender routed to @Local MCP 2), Blender 5.2 IK/FK Control Rig, HardArmor 0.000mm Kabsch lock, SpringBone, Mixamo/Rigify/VRM/UE5 retargeting, and 3x3 ROM QC' },
  '2d-to-3d': { category: '3d-character-game', chainsTo: ['3D-texture', 'rigging', 'visual-eval'], purpose: '2D concept/turnaround to standalone rigged 3D .glb/.blend mesh (Track M #7C7C7C 2D layer-peel + per-part sub-assets, Track A Dual-Scale FlashVDM, Track B hard-surface, Track C MPFB2 humans; Blender/GPU routed to @Local MCP 2)' },
  '3D-texture': { category: '3d-character-game', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Per-part multi-UDIM & XAtlas UVs, tiled weave/leather micro-normals, Hunyuan3D-Paint MVD, StableGen Dirichlet UV pull-baking, Cycles 16-bit Normal/AO baking, ORM packing, and .glb QC (routed to @Local MCP 2)' },
  'hunyuan3d-2-1-human': { category: '3d-character-game', chainsTo: ['blender', 'visual-eval'], purpose: 'Dedicated Hunyuan3D 2.1 (3.3B DiT + PaintPBR) multi-view 3D reconstruction, 16GB VRAM quantization/offload, and delighting' },
  'game-engineer': { category: '3d-character-game', chainsTo: ['ponytail', 'personaloop', 'visual-eval'], purpose: 'Full-lifecycle Godot 4 (GDScript) & Web (Phaser/Three.js) architecture, fixed-timestep physics, A*/hex pathfinding, combat/economy simulation, saves/netcode, and OpenGame debug ledger' },
  newarth: { category: '3d-character-game', chainsTo: ['game-engineer', 'newarth-build', 'game-character'], purpose: 'Master game-engineering blueprint for Newarth: The Second Dawn (Godot 4 tactical 2.5D RPG architecture, factions, combat systems, and asset integration)' },
  'newarth-build': { category: '3d-character-game', chainsTo: ['game-engineer', 'visual-eval'], purpose: 'Metric 3D pinhole-perspective settlement vistas (village/city/capital), terrace-grid alignment, >=5.0m forecourts, and curtain-wall vs barricade defense rules' },
  personaloop: { category: 'video-multimodal-qa', chainsTo: ['visual-eval', 'web-perf'], purpose: 'Human-behavior UX/playtest diagnostics (Shannon-Fitts, Hick load, rage-clicks, Run 1 vs 2 learnability, SUS score) across levels 1-4' },
  'personaloop-testing-agent': { category: 'video-multimodal-qa', chainsTo: ['visual-eval'], purpose: 'Offline multi-persona PersonaLoop orchestrator across web, Android, desktop, and Godot apps' },
  'personaloop-gamer': { category: 'video-multimodal-qa', chainsTo: ['visual-eval'], purpose: 'Gamer persona playtesting for combat feel, frame pacing, controls, and HUD overlap' },
  'personaloop-officer': { category: 'video-multimodal-qa', chainsTo: ['visual-eval'], purpose: 'Officer persona QA for forms, admin tables, spreadsheets, and enterprise workflows' },
  'personaloop-artist': { category: 'video-multimodal-qa', chainsTo: ['visual-eval'], purpose: 'Artist persona audit for creative studios, typography, button contrast, and alignment' },
  'video-engineering': { category: 'video-multimodal-qa', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Modular .veproj.json commercial & AI V2V film production (:8490), Blender 3D greybox shot-previz, LTX-Video 2B / Seedance mastering, OTIO/FFmpeg editing, and 10-gate video QC' },
  'minimax-h3-director': { category: 'video-multimodal-qa', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Blender 5.2 3D previz + Qwen storyboard plates -> Film-Strip MiniMax H3 production (:8388/:8189)' },
  'voice-director': { category: 'video-multimodal-qa', chainsTo: ['local-workspace'], purpose: '48 kHz cloned-voice podcast mastering (Prosody-RAG + Exact Glottal PS-WSOLA + Latin/EN IPA + lo-fi bed, GPU routed to @Local MCP 2) & 5-Act .vds 20-persona audiobooks (:8768)' },
  'comic-author': { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Sequential comic/manga/webtoon storyboarding, lettering, and 12-layer editable SmartComic (:8588) page compilation' },
  'ui-ux-design': { category: 'visual-art-design', chainsTo: ['visual-eval', 'web-perf'], purpose: 'UI/UX design intelligence (v3.1), 6-axis anti-sameness theme dealer, anti-reskin diff gate, Material 3 / HIG / desktop layouts, and copy/design linters' },
  'web-perf': { category: 'coding-mcp', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Playwright LCP/CLS/INP Web Vitals trace -> >=92/100 interface evaluation' },
  'visual-eval': { category: 'visual-art-design', chainsTo: ['local-workspace', 'gemini-decision'], purpose: 'v5.2 >=92/100 commercial visual gate, Vision Engine v2.0 (Two-Tier overview + 1:1 ROI crop/tiles/contact_sheet, 100%-res vi+en OCR, read-only mounts, 2-phase undoable sorting), HANT_01..25, UI contrast, and >=9.6/10 figure gate' },
  vectorart: { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: '16-preset vector illustration & 16-gate pre-press QC -> >=92/100 visual gate + bare [LOCAL_MEDIA]' },
  'logo-designer': { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Vector emblem/wordmark compilation (.ai/.svg/.pdf) -> >=92/100 visual gate + bare [LOCAL_MEDIA]' },
  'font-designer': { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Vietnamese Unicode .ttf/.otf compilation -> specimen board >=92/100 visual gate' },
  painting: { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Kubelka-Munk / impasto layered .psd synthesis -> >=92/100 visual gate + [LOCAL_MEDIA:compare]' },
  photomanip: { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'LightCraft RAW grading, projective metrology, Qwen Studio portrait retouching, DINOv2-AVA neural gallery curation & media_vision 2-phase undoable photo sorting -> >=92/100 visual gate' },
  autoslide: { category: 'visual-art-design', chainsTo: ['visual-eval', 'local-workspace'], purpose: 'Editable PowerPoint (.pptx) & Keynote presentation generation' },
  'scientific-writing': { category: 'academic-bio-sim', chainsTo: ['graph-statistics', 'audit-article-jev', 'scientific-review', 'visual-eval'], purpose: 'Graph-engineered IMRaD scientific prose & journal house style (mandatorily paired with the 5-skill Scientific Writing Core Bundle)' },
  'graph-statistics': { category: 'academic-bio-sim', chainsTo: ['visual-eval', 'smartdocs-manuscript'], purpose: '3-round PDCA publication figure + .gridcraft/.xlsx -> >=92/100 visual gate -> manuscript embedding' },
  'audit-article-jev': { category: 'academic-bio-sim', chainsTo: ['jev-notary', 'scientific-review'], purpose: 'Empirical raw-data-to-manuscript numerical concordance audit with mandatory Ed25519 Jev Notary attestation' },
  'scientific-review': { category: 'academic-bio-sim', chainsTo: ['smartdocs-manuscript', 'graph-statistics'], purpose: 'Methodological/statistical/DOI referee audit -> targeted manuscript & figure revision' },
  'research-co-writer': { category: 'academic-bio-sim', chainsTo: ['smartdocs-manuscript', 'graph-statistics', 'scientific-review'], purpose: '7-phase empirical life-sciences co-authoring -> CWYW compilation -> statistical & referee critique' },
  'smartdocs-manuscript': { category: 'academic-bio-sim', chainsTo: ['graph-statistics', 'visual-eval', 'scientific-review'], purpose: 'OpenAlex/PubMed retrieval + EndNote 21 CWYW .docx/.pdf + Jev Notary concordance -> peer review audit' },
  vpa: { category: 'academic-bio-sim', chainsTo: ['smartdocs-manuscript', 'scientific-review'], purpose: 'Deterministic Scimago Q1-Q4 / Scopus / NAFOSTED journal matching, $0 APC vs Gold OA filtering, CrossRef OA-flip check, and bundling' },
  collect: { category: 'academic-bio-sim', chainsTo: ['scientific-writing', 'smartdocs-manuscript'], purpose: 'Autonomous scientific collector for full-text PDFs, preprints, protocols, sequences, and 3D PDB/AlphaFold structures' },
  gromacs: { category: 'academic-bio-sim', chainsTo: ['gromacs-audit', 'graph-statistics'], purpose: 'GROMACS molecular dynamics compilation, .mdp setup, simulation execution, and trajectory analysis' },
  'gromacs-audit': { category: 'academic-bio-sim', chainsTo: ['graph-statistics', 'audit-article-jev'], purpose: 'LIVE-COMS anti-fabrication thermodynamic, equilibration, and convergence auditor for GROMACS MD' },
  'gromacs-colab': { category: 'academic-bio-sim', chainsTo: ['gromacs', 'gromacs-audit'], purpose: 'GPU-accelerated GROMACS molecular dynamics provisioning, SSH/background execution, and Drive checkpointing on Google Colab (A100/L4/T4)' },
  genomics: { category: 'academic-bio-sim', chainsTo: ['graph-statistics', 'scientific-writing'], purpose: 'WGS/WES/RNA-seq alignment, variant calling, Ensembl/gnomAD/ClinVar/AlphaGenome lookups, and multi-omics QC' },
  'book-continuity-ledger': { category: 'academic-bio-sim', chainsTo: ['smartdocs-manuscript', 'local-workspace'], purpose: 'Partitioned Canon + Ledger Gemini Notebooks -> multi-chapter CWYW compilation & Jev concordance' },
  sce: { category: 'curriculum-obe', chainsTo: ['curriculumn-skill-sce-system', 'local-workspace'], purpose: 'OBE PEO/PLO/CLO/IPM academic design -> SCE JSON schema export & validation' },
  'curriculumn-skill-sce-system': { category: 'curriculum-obe', chainsTo: ['sce', 'ponytail', 'local-workspace'], purpose: 'SCE JSON import/export & NFC CourseID audit -> minimal-diff TypeScript/JSON verification' },
  'luan-giai-dau-so': { category: 'curriculum-obe', chainsTo: [], purpose: 'Deterministic Vietnamese Tu Vi Dau So chart construction, Stage-2 ASCII confirmation, and interpretation' }
});

export const DEFAULT_SKILL_CHAINS = Object.freeze(
  Object.fromEntries(Object.entries(SMART_PLANNER_PURPOSE_INDEX).map(([k, v]) => [k, { chainsTo: v.chainsTo, stageRole: v.purpose }]))
);

export function getSkillMicroDirectives(skillNames = []) {
  const out = {};
  for (const raw of (skillNames || []).slice(0, 5)) {
    const name = String(raw || '').trim();
    if (!name) continue;
    const direct = SKILL_MICRO_DIRECTIVES[name] || SKILL_MICRO_DIRECTIVES[name.toLowerCase()];
    const fallback = SMART_PLANNER_PURPOSE_INDEX[name]?.purpose || SMART_PLANNER_PURPOSE_INDEX[name.toLowerCase()]?.purpose || '';
    const text = (direct || fallback).slice(0, 300);
    if (text) out[name] = text;
  }
  return out;
}

export const SMART_PLANNER_RULES = [
  { re: /\b(game[- ]character|2\.5d\s+character|faction[- ]first|faction\s+roster|sprite\s+strip|matte_white_bg|build_faction_approval_page|goddess\s+arena)\b/i, primary: ['game-character'], deferred: ['visual-eval', 'blender', 'rigging'] },
  { re: /\b(three\.?js|webgl2?|webgpu|sdf[- ]sculpt\w*|glsl\b|tsl\s+shader|orbitcontrols|three[- ]viewer)\b/i, primary: ['threejs'], deferred: ['visual-eval'] },
  { re: /\b(genie[- ]?4|live\s+world|interactive\s+world\s+sim)/i, primary: ['genie-4-live-world'], deferred: ['game-engineer', 'threejs'] },
  { re: /\b(blender[- ]sculpting|sculpt.*rigged|mixamo.*ch46|radial\s+falloff\s+sculpt|preserve.*uv.*sculpt)\b/i, primary: ['blender-sculpting'], deferred: ['blender', 'visual-eval'] },
  { re: /\b(rigging|auto[- ]?rig\w*|rigging_pipeline_cli|rig_anim_oracle|armature|skinning\s+weight\w*|bone\s+roll\w*|ik\/fk|control\s+rig|springbone|retarget\w*|mixamo|rigify|cloudrig|arkit|hardarmor|kabsch)\b/i, primary: ['rigging'], deferred: ['blender', 'visual-eval'] },
  { re: /\b(blender|\bbpy\b|mpfb2?|charmorph|blender_human_kit|blender_qa_oracle|geometry\s+nodes|xpbd\s+cloth|hair\s+grooming|human\s+cosmetics|retopo_pure_quad|9876)\b/i, primary: ['blender'], deferred: ['visual-eval', 'rigging'] },
  { re: /\b(2d[- ]to[- ]3d|concept\s+to\s+3d|turnaround\s+to\s+3d|turnaround\s+mold\w*|multi[- ]angle\s+2d|head\s+face\s+mold\w*|flashvdm|track_c_realistic_human|roi\s+qem)\b/i, primary: ['2d-to-3d'], deferred: ['3D-texture', 'rigging', 'visual-eval'] },
  { re: /\b(3d[- ]texture|xatlas|uv\s+pull[- ]?bak\w*|hunyuan3d[- ]paint|stablegen|orm\s+pack\w*|tangent\s+normal.*bake|empty[- ]scene.*glb)\b/i, primary: ['3D-texture'], deferred: ['visual-eval'] },
  { re: /\b(hunyuan3d[- ]2[._-]1|hy3dgen|paintpbr|3\.3b\s+dit)\b/i, primary: ['hunyuan3d-2-1-human'], deferred: ['blender', 'visual-eval'] },
  { re: /\b(newarth\s*:\s*the\s+second\s+dawn|\bnewarth\b(?!.*(?:panorama|vista|terrace|forecourt|curtain\s+wall)))/i, primary: ['newarth', 'game-engineer'], deferred: ['newarth-build', 'visual-eval'] },
  { re: /\b(newarth[- ]build|settlement\s+panorama|pinhole\s+perspective|terrace[- ]grid|curtain\s+wall\w*|forecourt\s+clearance|village\s+barricade\w*)\b/i, primary: ['newarth-build'], deferred: ['game-engineer', 'visual-eval'] },
  { re: /\b(game[- ]engineer|godot\s*4|\bgdscript\b|phaser|hex\s+pathfinding|a\*\s*pathfinding|fixed[- ]timestep|balance_simulator|opengame|game_audit)\b/i, primary: ['game-engineer'], deferred: ['ponytail', 'personaloop-gamer'] },
  { re: /\b(video[- ]engineering|videocraft|\.veproj|8490|ltx[- ]video|seedance|\bv2v\b|3d\s+previz|commercial\s+ad|opentimelineio)\b/i, primary: ['video-engineering'], deferred: ['visual-eval', 'local-workspace'] },
  { re: /\b(gemini[- ]omni|omni[- ]1\.1[- ]flash|first[- ]and[- ]last[- ]frame)\b/i, primary: ['gemini-omni-flash-api'], deferred: ['gemini-api-dev'] },
  { re: /\b(gemini[- ]live[- ]api|gemini[- ]live[- ]1|bidirectional\s+audio|ephemeral\s+token.*live)\b/i, primary: ['gemini-live-api-dev'], deferred: ['gemini-api-dev'] },
  { re: /\b(gemini[- ]embeddings|embeddings[- ]rag|vector\s+store.*gemini)\b/i, primary: ['gemini-embeddings-rag'], deferred: ['gemini-api-dev'] },
  { re: /\b(google-genai|@google\/genai|gemini[- ]api[- ]dev|generatecontent)\b/i, primary: ['gemini-api-dev'], deferred: ['ponytail'] },
  { re: /\b(gemini[- ]api[- ]cli)\b/i, primary: ['gemini-api-cli'], deferred: ['local-workspace'] },
  { re: /\b(building[- ]data[- ]apps|bigquery.*(?:dashboard|streamlit|react)|gemini\s+data\s+analytics)\b/i, primary: ['building-data-apps'], deferred: ['ui-ux-design', 'ponytail'] },
  { re: /\b(comic[- ]author|comicmaster|smartcomic|8588|manga|webtoon|graphic\s+novel|speech\s+balloon\w*)\b/i, primary: ['comic-author'], deferred: ['visual-eval'] },
  { re: /\b(scientific[- ]writing|\bimrad\b|write\s+(?:a\s+)?(?:scientific\s+)?(?:paper|manuscript|article)|journal\s+revision|cover\s+letter.*journal)\b/i, primary: ['scientific-writing', 'graph-statistics', 'audit-article-jev', 'scientific-review', 'visual-eval'], deferred: ['vpa', 'smartdocs-manuscript'], isScientificBundle: true },
  { re: /\b(audit[- ]article[- ]jev|numerical\s+traceability|empirical\s+concordance|manuscript.*jev)\b/i, primary: ['audit-article-jev'], deferred: ['jev-notary', 'scientific-review'] },
  { re: /\b(gromacs[- ]colab|colab.*gromacs|gmx_mpi.*colab|condacolab.*gmx)\b/i, primary: ['gromacs-colab', 'gromacs', 'gromacs-audit'], deferred: ['graph-statistics'] },
  { re: /\b(gromacs|gromacs[- ]audit|\.mdp\b|\bgmx\b|molecular\s+dynamics|martini\s*3|umbrella\s+sampling|\bwham\b|\brmsd\b|\brmsf\b)\b/i, primary: ['gromacs', 'gromacs-audit'], deferred: ['graph-statistics'] },
  { re: /\b(genomics|\bwgs\b|\bwes\b|rna[- ]?seq|variant\s+calling|\bvcf\b|\bfastq\b|alphagenome|clinvar|gnomad)\b/i, primary: ['genomics'], deferred: ['graph-statistics'] },
  { re: /\b(collect\s+(?:papers?|preprints?|protocols?|pdb)|pdb\/alphafold|fetch\s+full[- ]text\s+articles?)\b/i, primary: ['collect'], deferred: ['scientific-writing'] },
  { re: /\b(mcp[- ]hq[- ]triage|triage.*mcp|funnel\s+down|bridge\s+502|autostart[- ]daemon)\b/i, primary: ['mcp-hq-triage', 'local-workspace'], deferred: ['ponytail'] },
  { re: /\b(computer[- ]control|print[- ]?queue|printer\s+spool|taildrop|ghosted\s+process\w*|bloat\w*\s+process\w*)\b/i, primary: ['computer-control', 'local-workspace'], deferred: [] },
  { re: /\b(cloud[- ]swarm[- ]sandbox|createdesktopw|virtual\s+desktop\s+sandbox)\b/i, primary: ['cloud-swarm-sandbox'], deferred: ['sdd-swarm'] },
  { re: /\b(cloud[- ]vm[- ]turbo|\/dev\/shm|openblas.*pin)\b/i, primary: ['cloud-vm-turbo'], deferred: ['ponytail'] },
  { re: /\b(migrate[- ]agent[- ]settings|import.*(?:claude\s+code|cursor|codex)\s+(?:config|mcp|skills))\b/i, primary: ['migrate-agent-settings'], deferred: [] },
  { re: /@local mcp|dibridge|bridge\.mjs|batch_action|local workspace|mcp server/i, primary: ['local-workspace'], deferred: ['ecosystem-toolkit'] },
  { re: /\b(agent-desktop|agent-browser|chrome-devtools|ast-grep|\bsg\b|rtk|iron-proxy|egress-proxy|phantom[- ]token|mcp[- ]apps|ext-apps|dpop|etag|context7|serena|ecosystem-cli|provenance|tool[- ]recipe)\b/i, primary: ['ecosystem-toolkit'], deferred: ['local-workspace', 'ponytail'] },
  { re: /\b(sdd-swarm|\/swarm|subagent-driven|flat[- ]window|adversarial verifier|worktree lane)\b/i, primary: ['sdd-swarm', 'ponytail'], deferred: ['jev-notary'] },
  { re: /(\/goal|lwt-goal|lwt_goal|test-until-pass|oracle loop)/i, primary: ['goal', 'ponytail'], deferred: ['jev-notary'] },
  { re: /\b(dual-harness|co-execution|file claim|antigravity sync)\b/i, primary: ['dual-harness-sync'], deferred: [] },
  { re: /\b(archify|graphify|knowledge graph|architecture explorer|foreign key|dependency map)\b/i, primary: ['archify'], deferred: [] },
  { re: /\b(jev|notary|ed25519|attestation|11436)\b/i, primary: ['jev-notary'], deferred: [] },
  { re: /\b(ui\/ux|ui-ux-design|design system|glassmorphism|theme dealer|wireframe layout|material 3)\b/i, primary: ['ui-ux-design'], deferred: ['visual-eval', 'web-perf'] },
  { re: /\b(web-perf|web vitals|lcp|cls|inp\b|layout thrash|playwright trace)\b/i, primary: ['web-perf'], deferred: ['visual-eval'] },
  { re: /\b(gemini[- ]decision|decisions?\s+api|decision[- ]2|classifyMediaWithDecision)\b/i, primary: ['gemini-decision'], deferred: ['visual-eval'] },
  { re: /\b(visual_eval|visual-eval|media_vision|character_visual_oracle|human_anatomy_oracle|contact_sheet|curate_plan|curate_apply|mount_add|screenshot audit|pixel forensics|commercial gate|roi\s+crop|4k\s+ocr|vietnamese\s+ocr)\b/i, primary: ['visual-eval'], deferred: ['local-workspace'] },
  { re: /\b(sort\s+(?:local\s+)?(?:photos?|images?|media|gallery)|deduplicat\w+\s+(?:photos?|images?)|burst\s+photos?|gallery\s+curat\w*)\b/i, primary: ['visual-eval', 'photomanip'], deferred: ['local-workspace'] },
  { re: /\b(personaloop|human[- ]behavior|test like a human|sus score|rage[- ]?click|fitts|gamer level|officer level|artist level)\b/i, primary: ['personaloop'], deferred: ['visual-eval'] },
  { re: /\b(logo|wordmark|monogram|adaptive icon|brand mark)\b/i, primary: ['logo-designer'], deferred: ['visual-eval'] },
  { re: /\b(vectorart|vector illustration|\.ai\b|\.eps\b|cutcontour|dtg|t-shirt|engraving)\b/i, primary: ['vectorart'], deferred: ['visual-eval'] },
  { re: /\b(font|typeface|\.ttf\b|\.otf\b|diacritics|vietnamese unicode|glyph)\b/i, primary: ['font-designer'], deferred: ['visual-eval'] },
  { re: /\b(painting|impasto|oil paint|watercolor|kubelka|\.psd\b)\b/i, primary: ['painting'], deferred: ['visual-eval'] },
  { re: /\b(colab[-\s_]*(?:ai|glimmer|qwen|resources)|qwen[-\s_]*image[-\s_]*2\.1|muse[-\s_]*glimmer|8086|8087|18086)\b/i, primary: ['colab-resources'], deferred: ['visual-eval'] },
  { re: /\b(photomanip|retouch|lightcraft|horizon solver|qwen portrait|8288)\b/i, primary: ['photomanip'], deferred: ['visual-eval'] },
  { re: /\b(minimax|video script|storyboard|8388|8189|filmstrip)\b/i, primary: ['minimax-h3-director'], deferred: ['visual-eval'] },
  { re: /\b(voice-director|voice[\s_-]?clon\w*|prosody|vieneu|wsola|psola|audiobook|podcast|\.vds\b|8768|tts)\b/i, primary: ['voice-director'], deferred: [] },
  { re: /\b(scimago|scopus|nafosted|oa-flip|journal finder|\bvpa\b)\b/i, primary: ['vpa'], deferred: ['smartdocs-manuscript'] },
  { re: /\b(superplot|biostatistics|violin plot|pub_graphics|stat bracket|gridcraft)\b/i, primary: ['graph-statistics'], deferred: ['visual-eval'] },
  { re: /\b(smartdocs|manuscript|endnote|\.enl\b|cwyw|pubmed|openalex)\b/i, primary: ['smartdocs-manuscript'], deferred: ['jev-notary'] },
  { re: /\b(autoslide|powerpoint|\.pptx\b|keynote deck|slide deck)\b/i, primary: ['autoslide'], deferred: ['visual-eval'] },
  { re: /\b(co-write|co-author|wet[- ]lab|raw lab data|sequencing qc)\b/i, primary: ['research-co-writer'], deferred: ['smartdocs-manuscript'] },
  { re: /\b(peer review|referee|concordance audit|scientific review|doi audit)\b/i, primary: ['scientific-review'], deferred: ['vpa'] },
  { re: /\b(monograph|textbook|multi-chapter|continuity ledger)\b/i, primary: ['book-continuity-ledger'], deferred: ['smartdocs-manuscript'] },
  { re: /\b(obe\b|ctdt|ctđt|\bplo\b|\bclo\b|bm05|bm06|syllabus)\b/i, primary: ['sce'], deferred: ['curriculumn-skill-sce-system'] },
  { re: /\b(tooladdsubject|sce json|resolveppclevel|strictnamematch)\b/i, primary: ['curriculumn-skill-sce-system'], deferred: ['ponytail', 'sce'] },
  { re: /\b(tu vi|tử vi|dau so|đẩu số|van han|đại hạn|lưu niên)\b/i, primary: ['luan-giai-dau-so'], deferred: [] },
  { re: /\b(bug|fix|refactor|implement|function|class|script|typescript|javascript|python|gdscript|code|ponytail|yagni)\b/i, primary: ['ponytail'], deferred: ['jev-notary'], isGenericFallback: true }
];

export const WORKSPACE_SKILL_PROFILES = [
  { re: /^(?:3d|hero)/i, primary: ['2d-to-3d', 'blender', 'rigging'], deferred: ['3D-texture', 'visual-eval'] },
  { re: /^(?:goddess|sprite[_ -]?generator)/i, primary: ['game-character', 'game-engineer'], deferred: ['blender', 'visual-eval'] },
  { re: /^(?:sunstone25d|sunstone_dash_25d|dinosling|galaxy[_ -]?invader|haven[_ -]?farm|dynomite2)/i, primary: ['game-engineer', 'threejs'], deferred: ['personaloop-gamer', 'visual-eval'] },
  { re: /^sce(?:_windows)?/i, primary: ['sce', 'curriculumn-skill-sce-system'], deferred: ['ui-ux-design', 'ponytail'] },
  { re: /^(?:md[_ -]?ai|virtual[_ -]?cells?)/i, primary: ['gromacs', 'gromacs-audit'], deferred: ['graph-statistics', 'scientific-writing'] },
  { re: /^smartcomic/i, primary: ['comic-author'], deferred: ['visual-eval'] },
  { re: /^(?:minimax|video[_ -]?generation)/i, primary: ['video-engineering', 'minimax-h3-director'], deferred: ['visual-eval'] },
  { re: /^autoslide/i, primary: ['autoslide'], deferred: ['visual-eval'] },
  { re: /^(?:logo[_ -]?designer|artcraft|designvault[_ -]?studio)/i, primary: ['logo-designer', 'vectorart'], deferred: ['ui-ux-design', 'visual-eval'] },
  { re: /^(?:website|webos)/i, primary: ['ui-ux-design', 'ponytail'], deferred: ['web-perf', 'visual-eval'] },
  { re: /^(?:sciforge|brainstorming|sciencerender)/i, primary: ['scientific-writing', 'graph-statistics', 'audit-article-jev', 'scientific-review', 'visual-eval'], deferred: ['smartdocs-manuscript', 'vpa'], isScientificBundle: true },
  { re: /^(?:qwen[_ -]?image[_ -]?2[-_.]1)/i, primary: ['photomanip', 'colab-resources'], deferred: ['visual-eval'] },
  { re: /^(?:computer\s*mcp|mcp|dibridge|computermcp-portable|remote-workspace-bridge)$/i, primary: ['local-workspace', 'ponytail'], deferred: ['jev-notary'] }
];

const FILE_EXT_SKILL_RULES = [
  { re: /\.(?:blend|fbx|obj|usd[ac]?)\b/i, primary: ['blender'], deferred: ['rigging', 'visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.glb\b/i, primary: ['threejs', '3D-texture'], deferred: ['blender', 'visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.(?:gd|tscn|tres)\b/i, primary: ['game-engineer'], deferred: ['personaloop-gamer', 'visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.(?:mdp|gro|xtc|edr|tpr|top)\b/i, primary: ['gromacs', 'gromacs-audit'], deferred: ['graph-statistics'], weight: 0.58, domainSpecific: true },
  { re: /\.(?:vcf|fastq|bam|bed)\b/i, primary: ['genomics'], deferred: ['graph-statistics'], weight: 0.58, domainSpecific: true },
  { re: /\.(?:enl|enlx)\b/i, primary: ['smartdocs-manuscript'], deferred: ['scientific-writing', 'vpa'], weight: 0.56, domainSpecific: true },
  { re: /\.veproj\.json\b/i, primary: ['video-engineering'], deferred: ['visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.vds\b/i, primary: ['voice-director'], deferred: [], weight: 0.56, domainSpecific: true },
  { re: /\.(?:ttf|otf|ufo)\b/i, primary: ['font-designer'], deferred: ['visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.(?:ai|eps)\b/i, primary: ['vectorart'], deferred: ['visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.psd\b/i, primary: ['painting', 'photomanip'], deferred: ['visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.pptx\b/i, primary: ['autoslide'], deferred: ['visual-eval'], weight: 0.56, domainSpecific: true },
  { re: /\.(?:tsx|jsx|css|scss|html)\b/i, primary: ['ui-ux-design', 'ponytail'], deferred: ['visual-eval', 'web-perf'], weight: 0.48, domainSpecific: true },
  { re: /\.(?:mjs|cjs|js|ts|py|rs|go|java|cs)\b/i, primary: ['ponytail'], deferred: ['jev-notary'], weight: 0.28, domainSpecific: false }
];

const FAMILY_DISAMBIGUATIONS = [
  { members: ['threejs', 'game-character', 'blender', 'blender-sculpting', 'rigging', '2d-to-3d', '3D-texture', 'hunyuan3d-2-1-human'], hint: '3D/Character split: threejs = browser WebGL2/WebGPU viewers, SDF models & GLSL/TSL shaders; game-character = 2.5D faction rosters & Cycles NPR sprite strips; 2d-to-3d = standalone 3D .glb/.blend meshes from 2D art; blender = Blender 5.x bpy/MPFB2/retopo/hair/cloth; blender-sculpting = non-destructive vertex sculpting on pre-rigged FBXs; rigging = 83-bone IK/FK rigging, Kabsch armor lock & retargeting; 3D-texture = XAtlas UVs, pull-baking & ORM .glb QC.' },
  { members: ['game-engineer', 'newarth', 'newarth-build', 'game-character', 'personaloop', 'genie-4-live-world'], hint: 'Game split: game-engineer = Godot 4/Web gameplay, physics, pathfinding & balance code; newarth = Newarth tactical 2.5D RPG master architecture; newarth-build = 3D perspective town/city/capital vistas; game-character = 2.5D unit rosters & combat strips; genie-4-live-world = Genie 4 interactive world streaming; personaloop = human-like playtest QA.' },
  { members: ['video-engineering', 'minimax-h3-director', 'voice-director', 'gemini-omni-flash-api'], hint: 'Media split: video-engineering = .veproj.json commercial/V2V films (:8490) + Blender previz + LTX-Video 2B; minimax-h3-director = ComfyUI :8388 MiniMax H3 storyboards; gemini-omni-flash-api = Gemini Omni 1.1 Flash cloud SDK video generation/editing; voice-director = 48 kHz cloned-voice podcasts (routed to @Local MCP 2) & .vds 20-persona audiobooks (:8768).' },
  { members: ['ponytail', 'goal', 'sdd-swarm', 'dual-harness-sync'], hint: 'Coding split: ponytail = <250 LOC minimal-diff TDD; goal = single-target autonomous oracle loop; sdd-swarm = >=250 LOC disjoint .worktrees/ lanes + flat-window + @verifier; dual-harness-sync = concurrent Antigravity + Cloud file claims.' }
];

const workspaceContextCache = new Map();
const outcomePriorCache = new Map();

export function readWorkspaceModulationContext(rootDir, { ttlMs = 10000 } = {}) {
  if (!rootDir) return '';
  const abs = path.resolve(rootDir);
  const now = Date.now();
  const cached = workspaceContextCache.get(abs);
  if (ttlMs > 0 && cached && now - cached.at < ttlMs) return cached.hint;
  const parts = [];
  let planCompleted = false;
  try {
    const planPath = path.join(abs, 'TASK_PLAN.md');
    if (fs.existsSync(planPath)) {
      const raw = fs.readFileSync(planPath, 'utf8').slice(0, 2400);
      const lines = raw.split(/\r?\n/);
      const hasCompletedItems = lines.some((l) => /^\s*[-*]\s*\[[xX]\]/.test(l));
      const pendingLines = lines.filter(
        (l) => !/^\s*[-*]\s*\[[xX]\]/.test(l) && (/^\s*[-*]\s*\[[\s/]\]/.test(l) || /\[IN_PROGRESS\]|\[PENDING\]/i.test(l))
      );
      planCompleted = hasCompletedItems && pendingLines.length === 0;
      if (!planCompleted) {
        const headingLines = lines.filter((l) => /^#\s+/.test(l)).slice(0, 1);
        const activeLines = pendingLines.length > 0
          ? [...headingLines, ...pendingLines.slice(0, 5)].join(' ')
          : raw.slice(0, 420);
        if (activeLines.trim()) parts.push(activeLines.slice(0, 420));
      }
    }
  } catch {}
  try {
    const cpPath = path.join(abs, '.agents', 'checkpoint.json');
    if (fs.existsSync(cpPath)) {
      const cp = JSON.parse(fs.readFileSync(cpPath, 'utf8'));
      const nextStepStr = String(cp?.nextStep || '').trim();
      const cpDone = planCompleted || cp?.status === 'completed' || /^(?:completed|done|none|n\/a)\b|\b100%\b/i.test(nextStepStr);
      if (!cpDone) {
        if (cp?.goal) parts.push(String(cp.goal).slice(0, 220));
        if (nextStepStr) parts.push(nextStepStr.slice(0, 180));
      }
    }
  } catch {}
  const hint = parts.join(' | ').trim().slice(0, 700);
  if (workspaceContextCache.size >= 128) {
    const first = workspaceContextCache.keys().next().value;
    if (first !== undefined) workspaceContextCache.delete(first);
  }
  workspaceContextCache.set(abs, { hint, at: now });
  return hint;
}

export function recordSkillModulationOutcome(rootDir, { activeSkills = [], ok = true } = {}) {
  if (!rootDir) return null;
  const abs = path.resolve(rootDir);
  const agentsDir = path.join(abs, '.agents');
  const filePath = path.join(agentsDir, 'skill-outcomes.json');
  let store = { baseline: { ok: 0, total: 0 }, skills: {} };
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        store.baseline = parsed.baseline || { ok: 0, total: 0 };
        store.skills = parsed.skills || {};
      }
    }
    const cleanSkills = [...new Set((activeSkills || []).map((s) => String(s || '').trim()).filter(Boolean))];
    if (cleanSkills.length === 0) {
      store.baseline.total = (store.baseline.total || 0) + 1;
      if (ok) store.baseline.ok = (store.baseline.ok || 0) + 1;
    } else {
      for (const sk of cleanSkills) {
        if (!store.skills[sk]) store.skills[sk] = { ok: 0, total: 0 };
        store.skills[sk].total += 1;
        if (ok) store.skills[sk].ok += 1;
      }
    }
    if (fs.existsSync(agentsDir)) {
      fs.writeFileSync(filePath, JSON.stringify(store), 'utf8');
    }
  } catch {}
  outcomePriorCache.delete(abs);
  return store;
}

export function computeWorkspaceSkillOutcomePriors(rootDir, { forceRefresh = false, ttlMs = 60000 } = {}) {
  if (!rootDir) return {};
  const abs = path.resolve(rootDir);
  const now = Date.now();
  const cached = outcomePriorCache.get(abs);
  if (!forceRefresh && cached && now - cached.at < ttlMs) return cached.priors;
  const priors = {};
  try {
    const filePath = path.join(abs, '.agents', 'skill-outcomes.json');
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const base = parsed?.baseline || { ok: 0, total: 0 };
      const baseRate = base.total > 0 ? (base.ok + 1) / (base.total + 2) : 0.85;
      for (const [sk, rec] of Object.entries(parsed?.skills || {})) {
        if (!rec || (rec.total || 0) < 2) continue;
        const skRate = (rec.ok + 1) / (rec.total + 2);
        const lift = Math.max(-0.12, Math.min(0.18, +((skRate - baseRate) * 0.45).toFixed(4)));
        if (Math.abs(lift) >= 0.005) priors[sk] = lift;
      }
    }
  } catch {}
  if (outcomePriorCache.size >= 128) {
    const first = outcomePriorCache.keys().next().value;
    if (first !== undefined) outcomePriorCache.delete(first);
  }
  outcomePriorCache.set(abs, { priors, at: now });
  return priors;
}

export function detectConversationPhase({ toolName = '', toolArgs = {}, query = '', pdcaPhase = '' } = {}) {
  const explicitPdca = String(pdcaPhase || toolArgs?.pdca?.phase || '').trim().toLowerCase();
  if (explicitPdca === 'check' || explicitPdca === 'act') return 'verify';
  if (explicitPdca === 'do') return 'implement';
  if (explicitPdca === 'plan') return 'explore';

  const tLow = String(toolName || '').trim().toLowerCase();
  if (['verify_artifact', 'computer_mcp_verify', 'web_perf', 'media_vision', 'check_syntax'].includes(tLow)) return 'verify';
  if (['edit', 'write', 'write_file'].includes(tLow)) return 'implement';

  if (toolArgs && typeof toolArgs === 'object') {
    if (Array.isArray(toolArgs.searches) && toolArgs.searches.some((s) => s?.visual_eval || s?.code_audit || s?.personaloop || s?.vision)) {
      return 'verify';
    }
    const execBlocks = [
      ...(toolArgs.dsh_exec ? [toolArgs.dsh_exec] : []),
      ...(Array.isArray(toolArgs.dsh_exec_chain) ? toolArgs.dsh_exec_chain : []),
      ...(tLow === 'dsh_exec' ? [toolArgs] : [])
    ];
    for (const ex of execBlocks) {
      const cmdStr = [ex?.executable, ex?.command, ...(Array.isArray(ex?.args) ? ex.args : [])].filter(Boolean).join(' ');
      if (/(--test\b|\bpytest\b|\bcargo\s+test\b|\bgo\s+test\b|jev-gate\.mjs\b|\bvitest\b|\bjest\b)/i.test(cmdStr)) {
        return 'verify';
      }
    }
    if (
      (Array.isArray(toolArgs.edits) && toolArgs.edits.length > 0) ||
      (Array.isArray(toolArgs.files) && toolArgs.files.length > 0) ||
      toolArgs.coding_task ||
      execBlocks.length > 0
    ) {
      return 'implement';
    }
  }
  if (/\b(run\s+tests?|verify|audit|jev\s+notary|visual\s+gate|playwright\s+trace)\b/i.test(String(query || ''))) {
    return 'verify';
  }
  return 'explore';
}

export function explainSkillSelection(recommended = []) {
  const recLower = new Set(recommended.map(s => String(s).toLowerCase()));
  const recommendedDetails = recommended.map(name => {
    const entry = SMART_PLANNER_PURPOSE_INDEX[name] || Object.entries(SMART_PLANNER_PURPOSE_INDEX).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    return {
      name,
      category: entry?.category || 'general',
      purpose: entry?.purpose || 'Domain workflow skill',
      chainsTo: entry?.chainsTo || [],
      availableInCloudGemini: CLOUD_GEMINI_USER_SKILLS.has(name)
    };
  });
  const disambiguationHints = FAMILY_DISAMBIGUATIONS
    .filter(f => f.members.some(m => recLower.has(m.toLowerCase())))
    .map(f => f.hint);
  return { recommendedDetails, disambiguationHints };
}

export function extractTurnIntentSignal({ query = '', workspace = '', toolName = '', toolArgs = {}, activeGoal = '' } = {}) {
  const chunks = [];
  if (typeof query === 'string' && query.trim()) chunks.push(query.trim());
  if (typeof activeGoal === 'string' && activeGoal.trim() && activeGoal !== '(none set)') chunks.push(activeGoal.trim().slice(0, 300));
  if (toolArgs && typeof toolArgs === 'object') {
    for (const k of ['query', 'prompt', 'goal', 'plan', 'spec', 'summary', 'intent', 'topic', 'title', 'path', 'file_path', 'glob', 'command', 'executable']) {
      if (typeof toolArgs[k] === 'string' && toolArgs[k].trim()) chunks.push(toolArgs[k].trim().slice(0, 240));
    }
    if (Array.isArray(toolArgs.paths)) chunks.push(toolArgs.paths.slice(0, 12).join(' '));
    if (toolArgs.reads) {
      if (typeof toolArgs.reads.path === 'string') chunks.push(toolArgs.reads.path);
      if (typeof toolArgs.reads.glob === 'string') chunks.push(toolArgs.reads.glob);
      if (Array.isArray(toolArgs.reads.paths)) chunks.push(toolArgs.reads.paths.slice(0, 12).join(' '));
    }
    if (Array.isArray(toolArgs.edits)) chunks.push(toolArgs.edits.slice(0, 12).map(e => e?.path || '').join(' '));
    if (Array.isArray(toolArgs.files)) chunks.push(toolArgs.files.slice(0, 12).map(f => f?.path || f?.file_path || '').join(' '));
    if (Array.isArray(toolArgs.searches)) {
      chunks.push(toolArgs.searches.slice(0, 8).map(s => [s?.query, s?.path, s?.symbol, s?.visual_eval, s?.personaloop].filter(Boolean).join(' ')).join(' '));
    }
    if (toolArgs.dsh_exec) {
      chunks.push([toolArgs.dsh_exec.executable, toolArgs.dsh_exec.command, ...(Array.isArray(toolArgs.dsh_exec.args) ? toolArgs.dsh_exec.args.slice(0, 6).map(a => String(a).slice(0, 80)) : [])].filter(Boolean).join(' '));
    }
    if (toolArgs.pdca?.goal) chunks.push(String(toolArgs.pdca.goal).slice(0, 240));
  }
  if (!chunks.length && toolName && !['workspace_bootstrap', 'list_workspaces', 'list_dir', 'harness_skills'].includes(toolName)) {
    chunks.push(toolName);
  }
  return chunks.join(' | ').slice(0, 1600);
}

export function evaluateSmartPlannerSuggestion({
  query = '',
  workspace = '',
  toolName = '',
  toolArgs = {},
  activeGoal = '',
  contextHint = '',
  phase = '',
  outcomePriors = null,
  activeSkills = [],
  canonicalSkills = null,
  canonicalNames = null
} = {}) {
  const detectedPhase = phase || detectConversationPhase({ toolName, toolArgs, query });
  const turnOnlySignal = extractTurnIntentSignal({ query, workspace, toolName, toolArgs, activeGoal });
  const ambientContext = String(contextHint || '').trim();
  const inferredSignal = [turnOnlySignal, ambientContext].filter(Boolean).join(' | ').slice(0, 1600);
  const rawQuery = String(query || '').trim();
  const explicitTurnText = rawQuery || turnOnlySignal;

  const knownMap = new Map();
  for (const k of Object.keys(SMART_PLANNER_PURPOSE_INDEX)) knownMap.set(k.toLowerCase(), k);
  if (Array.isArray(canonicalSkills)) {
    for (const s of canonicalSkills) if (s?.name) knownMap.set(s.name.toLowerCase(), s.name);
  } else if (Array.isArray(canonicalNames)) {
    for (const n of canonicalNames) if (n) knownMap.set(String(n).toLowerCase(), String(n));
  }

  const scoreMap = new Map();
  const defMap = new Map();
  let matchedSpecificDomain = false;
  let isScientificBundle = false;

  const resolveKnown = (name) => {
    const hit = knownMap.get(String(name).toLowerCase()) || name;
    if (canonicalSkills && !knownMap.has(String(name).toLowerCase())) return null;
    return hit;
  };
  const addPrimary = (name, weight) => {
    const hit = resolveKnown(name);
    if (!hit) return;
    scoreMap.set(hit, Math.min(1, +((scoreMap.get(hit) || 0) + weight).toFixed(4)));
  };
  const addDeferred = (name, weight) => {
    const hit = resolveKnown(name);
    if (!hit) return;
    defMap.set(hit, Math.min(1, +((defMap.get(hit) || 0) + weight).toFixed(4)));
  };

  const applyDomainRules = (text, baseWeight) => {
    let hitAny = false;
    for (const rule of SMART_PLANNER_RULES) {
      if (rule.isGenericFallback) continue;
      if (rule.re.test(text)) {
        hitAny = true;
        if (rule.isScientificBundle) isScientificBundle = true;
        for (const p of rule.primary) addPrimary(p, baseWeight);
        for (const d of rule.deferred) addDeferred(d, +(baseWeight * 0.45).toFixed(3));
      }
    }
    for (const [low, canonicalName] of knownMap.entries()) {
      if (low === 'smart-planner' || (low.length < 3 && !(low === 'uv' && /\buv\s+(?:pip|run|venv|sync|lock|init|tool)\b/i.test(text)))) continue;
      const escaped = low.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:$|[^a-z0-9-])`, 'i').test(text)) {
        hitAny = true;
        addPrimary(canonicalName, +(baseWeight + 0.08).toFixed(3));
      }
    }
    return hitAny;
  };

  // 1. Score explicit turn signal (prompt/query + tool arguments)
  if (explicitTurnText) {
    if (applyDomainRules(explicitTurnText, 0.64)) matchedSpecificDomain = true;
  }

  // 2. Score file-extension & tool-touch signals (without suppressing workspace priors!)
  if (turnOnlySignal) {
    for (const extRule of FILE_EXT_SKILL_RULES) {
      if (extRule.re.test(turnOnlySignal)) {
        if (extRule.domainSpecific) matchedSpecificDomain = true;
        for (const p of extRule.primary) {
          if (p === 'ponytail' && isScientificBundle) continue;
          addPrimary(p, extRule.weight);
        }
        for (const d of extRule.deferred) addDeferred(d, 0.24);
      }
    }
  }

  // 3. Context fusion (TASK_PLAN.md + checkpoint.json) cures Turn-1 prompt blindness when turn signal has no specific domain match
  if (!matchedSpecificDomain && ambientContext) {
    if (applyDomainRules(ambientContext, 0.48)) matchedSpecificDomain = true;
  }

  // 4. Composable Workspace Domain Prior (attenuated ONLY when a conflicting non-coding domain already matched >= 0.56)
  const wsClean = String(workspace || '').trim();
  let matchedWorkspaceProfile = false;
  if (wsClean) {
    for (const wp of WORKSPACE_SKILL_PROFILES) {
      if (wp.re.test(wsClean)) {
        matchedWorkspaceProfile = true;
        const wpCategories = new Set(wp.primary.map((p) => SMART_PLANNER_PURPOSE_INDEX[p]?.category).filter(Boolean));
        let hasConflictingHighDomain = false;
        for (const [cand, sc] of scoreMap.entries()) {
          const cat = SMART_PLANNER_PURPOSE_INDEX[cand]?.category || 'general';
          if (sc >= 0.56 && cat !== 'coding-mcp' && !wpCategories.has(cat)) {
            hasConflictingHighDomain = true;
            break;
          }
        }
        const wsWeight = hasConflictingHighDomain ? 0.10 : 0.42;
        if (!hasConflictingHighDomain && wp.isScientificBundle) isScientificBundle = true;
        for (const p of wp.primary) addPrimary(p, wsWeight);
        for (const d of wp.deferred) addDeferred(d, hasConflictingHighDomain ? 0.06 : 0.20);
        break;
      }
    }
  }

  // 5. Generic coding fallback (ponytail) only when no specific domain or workspace profile matched
  if (!matchedSpecificDomain && scoreMap.size === 0 && explicitTurnText) {
    const genericRule = SMART_PLANNER_RULES.find((r) => r.isGenericFallback);
    if (genericRule && genericRule.re.test(explicitTurnText)) {
      for (const p of genericRule.primary) addPrimary(p, 0.34);
      for (const d of genericRule.deferred) addDeferred(d, 0.22);
    }
  }

  // 6. Fuzzy canonical description fallback
  if (scoreMap.size === 0 && explicitTurnText && Array.isArray(canonicalSkills)) {
    const terms = explicitTurnText.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    const scored = canonicalSkills.map((s) => {
      const hay = `${s.name} ${s.folder || ''} ${s.description || ''}`.toLowerCase();
      const sc = terms.reduce((acc, t) => acc + (hay.includes(t) ? (s.name.toLowerCase().includes(t) ? 3 : 1) : 0), 0);
      return { s, sc };
    }).filter((x) => x.sc >= 2).sort((a, b) => b.sc - a.sc);
    for (const item of scored.slice(0, 2)) addPrimary(item.s.name, 0.30);
  }

  // 7. Apply empirical workspace outcome priors [-0.12 .. +0.18]
  if (outcomePriors && typeof outcomePriors === 'object') {
    for (const [sk, prior] of Object.entries(outcomePriors)) {
      const numPrior = Number(prior) || 0;
      if (!numPrior) continue;
      const hit = resolveKnown(sk);
      if (!hit) continue;
      if (scoreMap.has(hit)) {
        scoreMap.set(hit, Math.max(0.05, Math.min(1, +((scoreMap.get(hit) || 0) + numPrior).toFixed(4))));
      }
    }
  }

  // 8. 0-Skill Fast Path for trivial pure Q&A / math / translation queries with no MCP tool touch or domain signal
  let zeroSkillFastPath = false;
  const qualifying = [...scoreMap.entries()].filter(([, sc]) => sc >= 0.22);
  if (qualifying.length === 0) {
    if (rawQuery && !toolName && !matchedWorkspaceProfile) {
      zeroSkillFastPath = true;
    } else {
      addPrimary('local-workspace', 0.25);
      addDeferred('ponytail', 0.18);
    }
  }

  // 9. Rank and cap focal working set (3 focal skills; 5 for mandatory Scientific Writing Core Bundle)
  const maxFocal = isScientificBundle ? 5 : 3;
  const ranked = [...scoreMap.entries()]
    .filter(([, sc]) => sc >= 0.22)
    .sort((a, b) => b[1] - a[1]);

  // Suppress generic ponytail fallback if >= 3 higher-scoring non-coding domain skills already fill the focal budget
  const filteredRanked = ranked.filter(([name], idx) => {
    if (name === 'ponytail' && matchedSpecificDomain && idx >= maxFocal) return false;
    return true;
  });

  const recommended = zeroSkillFastPath ? [] : filteredRanked.slice(0, maxFocal).map(([name]) => name);
  const scores = Object.fromEntries(filteredRanked.slice(0, 8));

  // 10. Phase-driven gate promotion ('explore' / 'implement' defer gates; 'verify' auto-promotes relevant gates)
  const recSet = new Set(recommended);
  const rawDeferred = [...defMap.entries()]
    .filter(([d]) => !recSet.has(d))
    .sort((a, b) => b[1] - a[1])
    .map(([d]) => d);

  const promotedGates = [];
  if (detectedPhase === 'verify' && !zeroSkillFastPath) {
    const activeSetLower = new Set([...recommended, ...(activeSkills || [])].map((s) => String(s).toLowerCase()));
    for (const d of rawDeferred) {
      if (VERIFICATION_GATE_SKILLS.has(d) && !promotedGates.includes(d)) promotedGates.push(d);
    }
    const codeSkills = ['ponytail', 'goal', 'sdd-swarm', 'ui-ux-design', 'curriculumn-skill-sce-system', 'building-data-apps'];
    const visualSkills = ['ui-ux-design', 'threejs', 'blender', '2d-to-3d', '3d-texture', 'game-character', 'vectorart', 'logo-designer', 'font-designer', 'painting', 'photomanip', 'graph-statistics', 'autoslide'];
    if (codeSkills.some((k) => activeSetLower.has(k))) {
      const jev = resolveKnown('jev-notary');
      if (jev && !recSet.has(jev) && !promotedGates.includes(jev)) promotedGates.push(jev);
    }
    if (visualSkills.some((k) => activeSetLower.has(k))) {
      const ve = resolveKnown('visual-eval');
      if (ve && !recSet.has(ve) && !promotedGates.includes(ve)) promotedGates.push(ve);
    }
  }
  const promotedSet = new Set(promotedGates);
  const deferredGates = zeroSkillFastPath
    ? []
    : rawDeferred.filter((d) => !promotedSet.has(d)).slice(0, 4);

  const activeLower = new Set((activeSkills || []).map((s) => String(s).toLowerCase()));
  const targetWorking = [...recommended, ...promotedGates];
  const alreadyActive = targetWorking.filter((n) => activeLower.has(n.toLowerCase()));
  const deltaToActivate = targetWorking.filter((n) => !activeLower.has(n.toLowerCase()));
  const { recommendedDetails, disambiguationHints } = explainSkillSelection(recommended);
  const cloudCandidates = deltaToActivate.filter((n) => CLOUD_GEMINI_USER_SKILLS.has(n)).map((n) => `user:${n}`);
  const effWs = wsClean || 'mcp';
  const activateMcp = deltaToActivate.length
    ? `harness_skills({ workspace: "${effWs}", action: "load", skills: ${JSON.stringify(deltaToActivate)} })`
    : null;
  const activateCloud = cloudCandidates.length
    ? `lookup_skills({ skill_names: ${JSON.stringify(cloudCandidates)} })`
    : null;
  const topicSignature = zeroSkillFastPath ? 'zero-skill' : (recommended.slice().sort().join(',') || 'baseline');
  const userFacingSuggestion = zeroSkillFastPath
    ? 'Smart-Planner (v3.1 modulator): 0-skill fast path for trivial query (0 extra skill tokens).'
    : (deltaToActivate.length
        ? `Smart-Planner (auto-loaded v3.1, phase=${detectedPhase}) suggests activating [${deltaToActivate.join(', ')}]${deferredGates.length ? ` (deferred gates: [${deferredGates.join(', ')}])` : ''} for this conversation.`
        : `Smart-Planner (auto-loaded v3.1, phase=${detectedPhase}): focal working set [${targetWorking.join(', ')}] is active.`);

  return {
    router: ALWAYS_ON_SMART_PLANNER_META,
    workspace: effWs,
    phase: detectedPhase,
    maxFocal,
    zeroSkillFastPath,
    inferredSignal: inferredSignal.slice(0, 240),
    topicSignature,
    scores,
    recommended,
    promotedGates,
    recommendedDetails,
    disambiguationHints,
    deferredGates,
    alreadyActive,
    deltaToActivate,
    activateMcp,
    activateCloud,
    userFacingSuggestion
  };
}

export function validateHarnessComponents(skillsRoot, { purposeIndex = SMART_PLANNER_PURPOSE_INDEX } = {}) {
  if (!skillsRoot || !fs.existsSync(skillsRoot)) {
    return { ok: true, skillsRoot: String(skillsRoot || ''), totalScanned: 0, validCount: 0, invalidCount: 0, issues: [] };
  }
  const absRoot = path.resolve(skillsRoot);
  const parentRoot = path.dirname(absRoot);
  const knownLower = new Set(['smart-planner', ...Object.keys(purposeIndex || {}).map((k) => k.toLowerCase())]);
  for (const rule of SMART_PLANNER_RULES) {
    for (const s of [...(rule.primary || []), ...(rule.deferred || [])]) knownLower.add(String(s).toLowerCase());
  }
  const entries = fs.readdirSync(absRoot, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const issues = [];
  let totalScanned = 0;

  for (const ent of entries) {
    const skillDir = path.join(absRoot, ent.name);
    const skillMd = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    totalScanned++;
    const raw = fs.readFileSync(skillMd, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fmText = fmMatch ? fmMatch[1] : '';
    const nameMatch = fmText.match(/^name:\s*(.+)$/m);
    const descMatch = fmText.match(/^description:\s*(.+)$/m);
    const fmName = nameMatch ? nameMatch[1].trim().replace(/^['"]|['"]$/g, '').replace(/^user:/i, '') : '';
    const hasDesc = Boolean(descMatch && descMatch[1].trim());
    const invalidFrontmatter = !(fmMatch && fmName && hasDesc);

    const reachable = knownLower.has(ent.name.toLowerCase()) || (fmName && knownLower.has(fmName.toLowerCase()));
    const unreachableTrigger = !reachable;

    // Strip fenced code blocks before checking concrete auxiliary references/* and scripts/* paths
    const proseOnly = raw.replace(/```[\s\S]*?```/g, '');
    const refRegex = /(?:^|[\s`"'(\[])((?:references|scripts)\/[A-Za-z0-9._/-]+\.(?:md|mjs|cjs|js|ts|py|json|yaml|yml|sh|ps1|txt))\b/g;
    const missingFiles = [];
    const seenRefs = new Set();
    for (const m of proseOnly.matchAll(refRegex)) {
      const relRef = m[1];
      if (!relRef || seenRefs.has(relRef) || /[*<>{}$]|\.\.\./.test(relRef)) continue;
      seenRefs.add(relRef);
      const inSkill = fs.existsSync(path.join(skillDir, ...relRef.split('/')));
      const inParent = fs.existsSync(path.join(parentRoot, ...relRef.split('/')));
      const inSiblingSkill = !inSkill && !inParent && entries.some((other) => fs.existsSync(path.join(absRoot, other.name, ...relRef.split('/'))));
      const inSiblingWs = !inSkill && !inParent && !inSiblingSkill && fs.existsSync(path.join(path.dirname(parentRoot), ent.name, ...relRef.split('/')));
      if (!inSkill && !inParent && !inSiblingSkill && !inSiblingWs) missingFiles.push(relRef);
    }

    if (invalidFrontmatter || unreachableTrigger || missingFiles.length > 0) {
      issues.push({
        skill: ent.name,
        invalidFrontmatter,
        unreachableTrigger,
        missingFiles
      });
    }
  }

  const invalidCount = issues.length;
  const validCount = Math.max(0, totalScanned - invalidCount);
  return {
    ok: invalidCount === 0,
    skillsRoot: absRoot,
    totalScanned,
    validCount,
    invalidCount,
    issues
  };
}
