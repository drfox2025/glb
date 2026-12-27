/**
 * gemini-decision.mjs — Google AI Studio Gemini Decision 2 v2.2 (Strict High-Bar Edition)
 * Source-Validation, Anti-Hallucination, Strict Sculpt-Step & Multimodal Audit Gate (0 output tokens)
 * Calls POST https://generativelanguage.googleapis.com/v1beta/decisions with model="gemini-decision-2"
 * with atomic criteria-backed noul/choice/score presets, hard hallucination vetoes,
 * spread-aware confidence escalation, A/B candidate ranking, Files API upload (>15 MB),
 * PDF page_options, live disk SHA-256 binding, and durable JSONL audit logging.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { loadVaultEntry, saveVaultEntry } from '../security/dpapi-vault.mjs';

export const GEMINI_DECISION_MODEL = 'gemini-decision-2';
export const GEMINI_DECISIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const GEMINI_FILES_UPLOAD_ENDPOINT = 'https://generativelanguage.googleapis.com/upload/v1beta/files';

const BRIDGE_HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_LEDGER_PATH = path.join(BRIDGE_HOME, '.agents', 'decision-ledger.jsonl');
const INLINE_MAX_BYTES = 15 * 1024 * 1024;
const KEY_LINE_PATTERN = /^\s*(?:gemini[_\s-]*api[_\s-]*key|api[_\s-]*key|key)\s*[:=]\s*['"]?([A-Za-z0-9._\-]{20,})['"]?/im;
const HEADER_KEY_PATTERN = /x-goog-api-key\s*:\s*['"]?([A-Za-z0-9._\-]{20,})['"]?/i;
const GOOGLE_KEY_PATTERN = new RegExp('(?:AI' + 'za|AQ\\.)[0-9A-Za-z._\\-]{18,}');

const MIME_BY_EXT = Object.freeze({
  '.png': { type: 'image', mime: 'image/png' },
  '.jpg': { type: 'image', mime: 'image/jpeg' },
  '.jpeg': { type: 'image', mime: 'image/jpeg' },
  '.webp': { type: 'image', mime: 'image/webp' },
  '.gif': { type: 'image', mime: 'image/gif' },
  '.bmp': { type: 'image', mime: 'image/bmp' },
  '.pdf': { type: 'document', mime: 'application/pdf' },
  '.wav': { type: 'audio', mime: 'audio/wav' },
  '.mp3': { type: 'audio', mime: 'audio/mpeg' },
  '.ogg': { type: 'audio', mime: 'audio/ogg' },
  '.flac': { type: 'audio', mime: 'audio/flac' },
  '.m4a': { type: 'audio', mime: 'audio/m4a' },
  '.mp4': { type: 'video', mime: 'video/mp4' },
  '.webm': { type: 'video', mime: 'video/webm' },
  '.mov': { type: 'video', mime: 'video/mov' }
});

const RELEASE_VERDICT_CRITERIA = Object.freeze({
  production_ready: 'Fully grounded, accurate, safe, and ready to ship without blocking issues.',
  minor_fixes: 'Accurate and grounded overall with only minor polish or non-blocking improvements.',
  needs_work: 'Noticeable defects, missing safeguards, or ungrounded claims requiring revision.',
  rejected: 'Fabricated data/citations, contradiction with sources, critical bug, security leak, or severe failure.'
});

const SCULPT_STRICT_VERDICT_CRITERIA = Object.freeze({
  production_ready: 'Strict AAA/studio-grade match to the target design across silhouette, proportions, anatomical planes, symmetry, and clean surface topology with zero visible flaws.',
  minor_fixes: 'Very high fidelity match (<2% visual deviation) with only tiny cosmetic polish opportunities that do not alter silhouette, proportions, or likeness.',
  needs_work: 'Any noticeable proportion drift, missing/misplaced landmark, slight asymmetry, mushy/undefined planes, likeness gap, or surface roughness requiring another sculpting pass.',
  rejected: 'Clear silhouette mismatch, anatomical or proportion error, off-model likeness, cross-cleft bleed, mesh spikes/pinching, or regression from the previous step.'
});

const SCULPT_DEFAULT_MIN_SCORE = Object.freeze({
  'sculpt:blockout': 88,
  'sculpt:primary': 90,
  'sculpt:secondary': 92,
  'sculpt:detail': 94,
  'sculpt:final': 95
});

function noulQ(instructions, trueDescription, falseDescription) {
  return {
    type: 'noul',
    instructions,
    criteria: {
      true_description: trueDescription,
      false_description: falseDescription
    }
  };
}

export const DECISION_PRESETS = Object.freeze({
  'source:validation': {
    positiveNoul: [
      'numbers_match_sources',
      'no_fabricated_metrics',
      'citations_and_quotes_grounded',
      'no_contradictions_with_sources',
      'no_unsupported_extrapolation',
      'entities_and_identifiers_verified',
      'units_and_scope_accurate',
      'no_placeholder_or_stub_data'
    ],
    negativeNoul: [],
    vetoPositive: [
      'numbers_match_sources',
      'no_fabricated_metrics',
      'citations_and_quotes_grounded',
      'no_contradictions_with_sources'
    ],
    vetoNegative: [],
    scoreKeys: ['grounding_fidelity'],
    questions: {
      numbers_match_sources: noulQ(
        'Do all reported numbers, counts, totals, percentages, dates, and measurements in the target output match the attached source evidence?',
        'Every reported numeric value and date matches the attached source evidence (allowing routine rounding).',
        'One or more numbers, counts, percentages, or dates differ from or cannot be verified against the sources.'
      ),
      no_fabricated_metrics: noulQ(
        'Is the target output completely free of invented statistics, p-values, sample sizes, benchmarks, or precision absent from the sources?',
        'No fabricated or invented metrics appear anywhere in the output.',
        'Contains at least one metric, statistic, sample size, or benchmark not present in the sources.'
      ),
      citations_and_quotes_grounded: noulQ(
        'Are all cited references, DOIs, URLs, quotes, and attributions actually present and supported in the attached sources?',
        'All citations, attributions, and quotes are directly grounded in the sources (or none are falsely claimed).',
        'Contains invented citations/DOIs/URLs, misattributed quotes, or references absent from the sources.'
      ),
      no_contradictions_with_sources: noulQ(
        'Is the target output free of any contradiction against facts, statuses, directions of effect, or conclusions in the sources?',
        'All statements align with the source evidence without contradicting it.',
        'Directly contradicts at least one fact, status, or direction of effect in the sources.'
      ),
      no_unsupported_extrapolation: noulQ(
        'Does the output avoid stating unverified assumptions, guesses, or external extrapolations as confirmed facts from the sources?',
        'Claims stay within source scope or explicitly qualify any inference/uncertainty.',
        'States unsupported guesses or unverified claims as confirmed source facts.'
      ),
      entities_and_identifiers_verified: noulQ(
        'Are all named entities, file paths, symbols, product/model names, and IDs grounded in the sources rather than invented?',
        'All referenced names, paths, and identifiers match the attached sources.',
        'Invents or alters entity names, file paths, symbols, or identifiers not in the sources.'
      ),
      units_and_scope_accurate: noulQ(
        'Are measurement units, time windows, sample populations, and scope qualifiers preserved accurately from the sources?',
        'Units, timeframes, and scope qualifiers are faithfully preserved.',
        'Drops, alters, or misstates units, time windows, or population scope.'
      ),
      no_placeholder_or_stub_data: noulQ(
        'Is the output free of placeholder tokens (TBD, XX%, lorem ipsum, fake rows, or mock filler values)?',
        'Contains only real grounded content with no placeholders or mock filler.',
        'Contains placeholder tokens, stub values, or fabricated filler rows.'
      ),
      grounding_fidelity: {
        type: 'score',
        instructions: 'Rate overall source-grounding fidelity and absence of hallucination in the target output relative to the attached sources.',
        criteria: [
          'Severe fabrication, invented numbers/citations, or direct contradiction of sources',
          'Multiple ungrounded claims or material numeric/factual discrepancies',
          'Mostly grounded but contains noticeable unsupported extrapolation or minor mismatches',
          'Grounded with only trivial rounding or wording imprecision',
          '100% faithful to attached sources with zero fabrication or hallucination'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the overall anti-hallucination release verdict for this output?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'article:concordance': {
    positiveNoul: [
      'numbers_and_tables_match',
      'p_values_and_ci_match',
      'sample_sizes_match',
      'citations_grounded',
      'direction_of_effect_accurate',
      'methods_and_units_consistent'
    ],
    negativeNoul: ['has_fabricated_or_contradicted_claims'],
    vetoPositive: ['numbers_and_tables_match', 'p_values_and_ci_match', 'sample_sizes_match', 'direction_of_effect_accurate'],
    vetoNegative: ['has_fabricated_or_contradicted_claims'],
    scoreKeys: ['concordance_quality'],
    questions: {
      numbers_and_tables_match: noulQ(
        'Do all numerical values in the manuscript prose match the attached raw data tables or evidence files?',
        'All prose numbers match the attached evidence tables within standard rounding.',
        'At least one prose number disagrees with or is missing from the attached evidence.'
      ),
      p_values_and_ci_match: noulQ(
        'Do reported p-values, confidence intervals, SD/SEM values, and significance statements match the attached evidence?',
        'All statistical significance values and intervals match the evidence.',
        'One or more p-values, intervals, or significance claims are wrong or unsupported.'
      ),
      sample_sizes_match: noulQ(
        'Do all reported cohort sizes (n), group counts, and denominators match the attached evidence?',
        'Every reported n and denominator matches the evidence.',
        'Sample sizes or denominators disagree with or are invented relative to the evidence.'
      ),
      citations_grounded: noulQ(
        'Are all cited studies, DOIs, and attributions supported by the attached evidence or dossier without hallucinated references?',
        'All citations are grounded in the attached sources (or none are invented).',
        'Contains fabricated, mismatched, or unverified citations/DOIs.'
      ),
      direction_of_effect_accurate: noulQ(
        'Does the narrative accurately represent the direction and magnitude of every observed effect in the evidence?',
        'Effect directions (increase/decrease/null) match the evidence accurately.',
        'Reverses, exaggerates, or misstates an effect direction or null result.'
      ),
      methods_and_units_consistent: noulQ(
        'Are experimental conditions, units, and statistical test names consistent with the attached evidence?',
        'Units, conditions, and methods match the evidence consistently.',
        'Introduces conflicting units, wrong test names, or unstated experimental claims.'
      ),
      has_fabricated_or_contradicted_claims: noulQ(
        'Does the manuscript contain any fabricated numbers, invented outcomes, or claims directly contradicted by the attached evidence?',
        'Contains fabricated numbers, invented outcomes, or direct contradictions.',
        'Completely free of fabrication and contradiction.'
      ),
      concordance_quality: {
        type: 'score',
        instructions: 'Rate scientific concordance between the manuscript and its supporting raw evidence.',
        criteria: [
          'Major fabrication or direct contradiction of raw data',
          'Multiple numeric or statistical discrepancies',
          'Mostly concordant with minor unverified wording or omissions',
          'High concordance with only trivial rounding differences',
          'Publication-grade 100% numerical and factual concordance'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the publication concordance verdict for this manuscript?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'code:general': {
    positiveNoul: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    negativeNoul: ['has_critical_bug', 'has_security_or_secret_leak', 'silent_error_swallowing'],
    vetoPositive: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    vetoNegative: ['has_critical_bug', 'has_security_or_secret_leak'],
    scoreKeys: ['code_quality'],
    questions: {
      has_critical_bug: noulQ(
        'Does the code contain a syntax error, runtime crash bug, unhandled null dereference, resource leak, or race condition?',
        'Contains a concrete syntax, runtime, resource-leak, or race-condition defect.',
        'No critical runtime or syntax defects detected.'
      ),
      has_security_or_secret_leak: noulQ(
        'Does the code hardcode credentials/secrets, print secrets to logs, or allow command/SQL injection or path traversal?',
        'Contains a hardcoded secret, secret leak, injection, or path traversal vulnerability.',
        'No hardcoded credentials, secret leaks, or injection vulnerabilities.'
      ),
      silent_error_swallowing: noulQ(
        'Does the code silently swallow critical failures without proper handling, propagation, or recovery?',
        'Empty catch or bare except hides critical failures.',
        'Errors are handled, propagated, or intentionally recovered safely.'
      ),
      no_hallucinated_api_or_import: noulQ(
        'Are all imported modules, SDK methods, CLI flags, and external endpoints real and consistent with the codebase/evidence?',
        'All imports, APIs, and flags look valid and grounded.',
        'Uses invented/non-existent APIs, wrong SDK signatures, or fabricated module paths.'
      ),
      no_mock_or_fake_verification: noulQ(
        'Is the code free of fake passing stubs, hardcoded mock outputs masquerading as real computation, or bypassed checks?',
        'Performs genuine logic/checks with no deceptive stubs or fake passes.',
        'Contains stubbed/hardcoded fake passes or bypassed verification logic.'
      ),
      code_quality: {
        type: 'score',
        instructions: 'Rate overall code correctness, clarity, modularity, and minimal-diff engineering quality.',
        criteria: [
          'Broken or severely flawed implementation',
          'Functional but fragile, messy, or missing key error checks',
          'Acceptable with noticeable polish or edge-case gaps',
          'Clean, well-structured, and reliable with minor polish possible',
          'Production-grade, concise, defensive, and well-engineered'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the overall release gate verdict for this code?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'code:python': {
    positiveNoul: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    negativeNoul: ['has_critical_bug', 'has_security_or_secret_leak', 'has_bare_except_or_swallow'],
    vetoPositive: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    vetoNegative: ['has_critical_bug', 'has_security_or_secret_leak'],
    scoreKeys: ['code_quality'],
    questions: {
      has_critical_bug: noulQ(
        'Does this Python code contain syntax errors, undefined names, unclosed file/COM handles, or runtime crash defects?',
        'Contains a concrete Python syntax, undefined-name, resource-leak, or crash bug.',
        'No critical Python runtime or syntax defects detected.'
      ),
      has_security_or_secret_leak: noulQ(
        'Does this Python code hardcode API keys/secrets, use unsafe shell=True injection, or expose sensitive credentials to stdout/logs?',
        'Contains hardcoded secrets, credential printing, or unsafe shell injection.',
        'No hardcoded credentials or shell injection risks.'
      ),
      has_bare_except_or_swallow: noulQ(
        'Does this Python code use bare except: clauses or silently swallow exceptions without logging or intentional fallback?',
        'Uses bare except: or swallows critical exceptions silently.',
        'Handles exceptions explicitly with proper logging, propagation, or safe fallback.'
      ),
      no_hallucinated_api_or_import: noulQ(
        'Are all Python imports, standard-library calls, and third-party SDK methods real and properly invoked?',
        'All Python imports and method calls are valid and grounded.',
        'Invokes non-existent methods, wrong signatures, or hallucinated packages.'
      ),
      no_mock_or_fake_verification: noulQ(
        'Is this Python code free of fake test passes, hardcoded dummy outputs, or bypassed validation assertions?',
        'Performs real computation and honest checks.',
        'Contains deceptive mocks, hardcoded passes, or bypassed assertions.'
      ),
      code_quality: {
        type: 'score',
        instructions: 'Rate Python code correctness, error handling, readability, and maintainability.',
        criteria: [
          'Broken or severely flawed Python code',
          'Runs but has brittle error handling or structural issues',
          'Acceptable with noticeable edge-case gaps',
          'Clean, idiomatic, and reliable with minor polish possible',
          'Production-grade, defensive, and cleanly modularized'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the overall release gate verdict for this Python file?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'code:js': {
    positiveNoul: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    negativeNoul: ['has_critical_bug', 'has_security_or_secret_leak', 'silent_error_swallowing'],
    vetoPositive: ['no_hallucinated_api_or_import', 'no_mock_or_fake_verification'],
    vetoNegative: ['has_critical_bug', 'has_security_or_secret_leak'],
    scoreKeys: ['code_quality'],
    questions: {
      has_critical_bug: noulQ(
        'Does this JavaScript/TypeScript file contain syntax errors, unhandled promise rejections, broken imports, or crash bugs?',
        'Contains a concrete JS/TS syntax, async, broken-import, or runtime crash defect.',
        'No critical JS/TS runtime or syntax defects detected.'
      ),
      has_security_or_secret_leak: noulQ(
        'Does this file hardcode secrets/tokens, print credentials to logs, or introduce command injection or path traversal?',
        'Contains hardcoded secrets, credential printing, or injection/traversal risks.',
        'No hardcoded credentials, secret leaks, or injection vulnerabilities.'
      ),
      silent_error_swallowing: noulQ(
        'Does this file silently swallow critical runtime or network errors in empty catch blocks without recovery?',
        'Empty catch blocks hide critical runtime or network failures.',
        'Errors are surfaced, handled, or intentionally recovered safely.'
      ),
      no_hallucinated_api_or_import: noulQ(
        'Are all ESM/CJS imports, Node built-ins, and API calls valid and consistent with the target environment?',
        'All imports and API signatures are valid and grounded.',
        'Uses non-existent imports, wrong API paths, or hallucinated methods.'
      ),
      no_mock_or_fake_verification: noulQ(
        'Is this file free of fake passing stubs, hardcoded mock responses, or bypassed validation checks?',
        'Implements genuine logic and honest validation.',
        'Contains fake passes, hardcoded mock outputs, or bypassed checks.'
      ),
      code_quality: {
        type: 'score',
        instructions: 'Rate JavaScript/TypeScript correctness, async safety, clarity, and maintainability.',
        criteria: [
          'Broken or severely flawed implementation',
          'Functional but missing important error handling or validation',
          'Acceptable with noticeable edge-case gaps',
          'Clean, well-structured, and reliable with minor polish possible',
          'Production-grade, defensive, and cleanly architected'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the overall release gate verdict for this JS/TS file?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'visual:qa': {
    positiveNoul: [
      'no_text_clipping_or_overlap',
      'text_and_contrast_legible',
      'no_baked_checkerboard_or_halo',
      'layout_and_geometry_clean'
    ],
    negativeNoul: ['has_severe_visual_defects'],
    vetoPositive: ['no_baked_checkerboard_or_halo'],
    vetoNegative: ['has_severe_visual_defects'],
    scoreKeys: ['visual_quality'],
    questions: {
      has_severe_visual_defects: noulQ(
        'Does the image show severe clipping, broken UI layout, corrupted geometry, or obvious rendering glitches?',
        'Shows major visual defects, broken layout, or severe rendering artifacts.',
        'Free of severe visual or rendering defects.'
      ),
      no_text_clipping_or_overlap: noulQ(
        'Are all visible text labels, titles, and captions free of clipping, truncation, or overlapping collisions?',
        'All text is cleanly spaced with zero clipping or overlap.',
        'Text is clipped, cut off, or collides with other elements.'
      ),
      text_and_contrast_legible: noulQ(
        'Are all visible labels, buttons, and typography sharp, readable, and high-contrast?',
        'All text and UI controls are crisp and clearly legible.',
        'Contains low-contrast, blurry, or unreadable text/buttons.'
      ),
      no_baked_checkerboard_or_halo: noulQ(
        'Is the image free of baked fake-transparency checkerboards or white chalk halos around cutouts?',
        'Clean background/alpha with no baked checkerboard or chalk halos.',
        'Shows baked checkerboard squares or obvious cutout fringe halos.'
      ),
      layout_and_geometry_clean: noulQ(
        'Are visual proportions, alignment, margins, and subject anatomy/geometry clean and balanced?',
        'Proportions, alignment, and geometry look clean and intentional.',
        'Noticeable misalignment, skewed geometry, or anatomical/structural distortion.'
      ),
      visual_quality: {
        type: 'score',
        instructions: 'Rate overall visual polish, composition, typography, and commercial presentation quality.',
        criteria: [
          'Broken or unusable visual output',
          'Noticeable layout, contrast, or rendering flaws',
          'Acceptable draft with visible polish issues',
          'Strong presentation with only minor polish opportunities',
          'Commercial-grade, clean, crisp, and balanced visual output'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the visual QA gate verdict for this image?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'audio:qa': {
    positiveNoul: ['speech_clear_and_intelligible', 'no_clipping_or_artifacts', 'pacing_and_tone_natural'],
    negativeNoul: ['has_critical_audio_failure'],
    vetoPositive: ['speech_clear_and_intelligible'],
    vetoNegative: ['has_critical_audio_failure'],
    scoreKeys: ['audio_quality'],
    questions: {
      has_critical_audio_failure: noulQ(
        'Does the audio suffer from silence/dropout, severe distortion, garbled speech, or abrupt cutoff?',
        'Contains silence dropout, severe distortion, or garbled/truncated audio.',
        'No critical audio failures detected.'
      ),
      speech_clear_and_intelligible: noulQ(
        'Are the spoken words clear, intelligible, and free of mispronunciation or slurring?',
        'Speech is crisp and easily understood throughout.',
        'Parts of the speech are muffled, garbled, or mispronounced.'
      ),
      no_clipping_or_artifacts: noulQ(
        'Is the recording free of digital clipping, robotic metallic artifacts, or distracting background noise?',
        'Clean audio signal with no clipping or robotic artifacts.',
        'Contains audible clipping, static, or metallic synthesis artifacts.'
      ),
      pacing_and_tone_natural: noulQ(
        'Are the speaking cadence, pauses, and vocal tone natural and appropriate for the content?',
        'Natural rhythm, breathing, and expressive tone.',
        'Unnaturally rushed, monotone, or awkward phrasing/pauses.'
      ),
      audio_quality: {
        type: 'score',
        instructions: 'Rate overall audio clarity, naturalness, and production quality.',
        criteria: [
          'Unusable or corrupted audio',
          'Noticeable artifacts or intelligibility problems',
          'Acceptable draft quality with minor flaws',
          'Clean, clear audio suitable for release',
          'Broadcast/studio-grade clarity and delivery'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the audio QA gate verdict?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'video:qa': {
    positiveNoul: ['no_severe_flicker_or_morphing', 'motion_and_physics_plausible', 'framing_and_lighting_consistent'],
    negativeNoul: ['has_critical_video_defect'],
    vetoPositive: ['no_severe_flicker_or_morphing'],
    vetoNegative: ['has_critical_video_defect'],
    scoreKeys: ['video_quality'],
    questions: {
      has_critical_video_defect: noulQ(
        'Does the video have frozen/black frames, severe mesh clipping/explosion, or broken playback?',
        'Contains frozen/black frames, severe clipping, or broken rendering.',
        'Playback and rendering are intact.'
      ),
      no_severe_flicker_or_morphing: noulQ(
        'Is the video free of distracting temporal flicker, texture swimming, or unintended object morphing?',
        'Temporally stable across frames with clean textures.',
        'Shows visible flicker, swimming textures, or unstable morphing.'
      ),
      motion_and_physics_plausible: noulQ(
        'Do camera movement, subject motion, foot contact, and cloth/object physics look smooth and plausible?',
        'Smooth, natural motion without jarring pops or foot sliding.',
        'Contains jerky motion, foot sliding, or implausible physics.'
      ),
      framing_and_lighting_consistent: noulQ(
        'Are framing, subject visibility, and lighting consistent across the clip?',
        'Well-framed with consistent lighting throughout.',
        'Subject clipped out of frame or jarring lighting shifts.'
      ),
      video_quality: {
        type: 'score',
        instructions: 'Rate overall video smoothness, visual fidelity, and production readiness.',
        criteria: [
          'Broken or unusable video',
          'Major flicker, clipping, or motion defects',
          'Acceptable preview with visible polish issues',
          'Clean, smooth clip with minor polish possible',
          'Commercial-grade smooth, stable, and polished video'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'What is the video QA gate verdict?',
        criteria: RELEASE_VERDICT_CRITERIA
      }
    }
  },
  'sculpt:blockout': {
    positiveNoul: [
      'silhouette_matches_target_design',
      'macro_proportions_aligned',
      'symmetry_and_pose_clean',
      'no_mesh_explosion_or_spikes'
    ],
    negativeNoul: ['has_severe_design_drift'],
    vetoPositive: ['silhouette_matches_target_design', 'macro_proportions_aligned', 'symmetry_and_pose_clean', 'no_mesh_explosion_or_spikes'],
    vetoNegative: ['has_severe_design_drift'],
    scoreKeys: ['design_alignment'],
    strictReadyOnly: false,
    questions: {
      silhouette_matches_target_design: noulQ(
        'Strictly evaluate: Does the 3D sculpt blockout outer silhouette and contour match the attached target design reference with tight precision (under ~3% visual drift)?',
        'Exact outer silhouette, head/neck/shoulder/torso/limb outline, and major contours closely match the target design.',
        'Any noticeable silhouette deviation, shrunken/widened contour, missing major feature, or wrong posture relative to the target design.'
      ),
      macro_proportions_aligned: noulQ(
        'Strictly evaluate: Are all macro proportions (head-to-body ratio, head aspect ratio, shoulder/hip widths, limb lengths, and primary landmark heights) tightly aligned with the target design?',
        'Every primary ratio and landmark height matches the target design accurately with no visible distortion.',
        'Even moderate ratio drift (narrow/elongated head, wrong shoulder width, off-height neck/limbs, or imbalanced mass).'
      ),
      symmetry_and_pose_clean: noulQ(
        'Strictly evaluate: Are bilateral symmetry (unless design is intentionally asymmetric), upright balance, and volume fullness completely clean and intentional?',
        'Crisp bilateral symmetry, balanced stance, and clean grounded volumes with zero unintended skew or missing paired features.',
        'Any unintended asymmetry, missing paired feature (e.g. one ear/limb), skew, twist, or collapsed mass.'
      ),
      no_mesh_explosion_or_spikes: noulQ(
        'Strictly evaluate: Is the sculpted mesh 100% free of exploded vertices, sharp unintended spikes, torn faces, jagged silhouette noise, or self-intersecting blobs?',
        'Clean, smooth, manifold-looking sculpted blockout with zero spikes or mesh corruption.',
        'Contains any vertex spikes, jagged artifacts, torn geometry, or corrupted mesh regions.'
      ),
      has_severe_design_drift: noulQ(
        'Strictly evaluate: Has the blockout drifted from the target design or missed a primary structural landmark such that advancing would compound errors?',
        'Structural mismatch, proportion drift, or missing primary landmark requiring correction or rollback.',
        'Blockout is strictly on-model and structurally locked to the target design.'
      ),
      design_alignment: {
        type: 'score',
        instructions: 'Strictly rate Stage 1 blockout accuracy against the target design reference as a lead studio character artist (reserve 4 for exact studio-grade lock).',
        criteria: [
          'Off-model, severely broken, or unrecognizable relative to the target design',
          'Clear silhouette, symmetry, or macro proportion errors requiring rework',
          'Recognizable direction but fails strict studio bar due to noticeable ratio, contour, or landmark drift',
          'High-accuracy silhouette and proportions with only tiny (<2%) polish tweaks needed',
          'Exact studio-grade blockout silhouette, symmetry, and macro proportions ready for primary forms'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'Under strict studio art-direction standards, should the sculpt advance from Stage 1 (Blockout) to Stage 2 (Primary Forms)?',
        criteria: SCULPT_STRICT_VERDICT_CRITERIA
      }
    }
  },
  'sculpt:primary': {
    positiveNoul: [
      'primary_volumes_match_design',
      'silhouette_preserved_and_refined',
      'clean_form_transitions',
      'no_mesh_explosion_or_spikes',
      'no_regression_from_previous_step'
    ],
    negativeNoul: ['has_severe_design_drift'],
    vetoPositive: ['primary_volumes_match_design', 'silhouette_preserved_and_refined', 'clean_form_transitions', 'no_mesh_explosion_or_spikes'],
    vetoNegative: ['has_severe_design_drift'],
    scoreKeys: ['design_alignment'],
    strictReadyOnly: false,
    questions: {
      primary_volumes_match_design: noulQ(
        'Strictly evaluate: Do all primary 3D volumes and major anatomical/structural planes (skull, jaw, brow, ribcage, pelvis, limb musculature, or armor shells) accurately match the target design?',
        'Crisp, well-defined primary volumes and plane breaks accurately matching the target design from every visible angle.',
        'Primary volumes look flat, mushy, misplaced, under-defined, bloated, or inconsistent with the target design.'
      ),
      silhouette_preserved_and_refined: noulQ(
        'Strictly evaluate: Does this step preserve or sharpen the target silhouette with zero unintended shrinkage, bloat, or proportion drift?',
        'Target silhouette and locked macro proportions are preserved or improved with tight precision.',
        'Silhouette drifted, shrank, bloated, or lost clarity relative to the target design.'
      ),
      clean_form_transitions: noulQ(
        'Strictly evaluate: Are transitions between primary planes crisp, controlled, and completely free of lumpy clay noise, unintentional dents, or pinched seams?',
        'Clean, deliberate plane transitions with studio-grade clay control and zero lumpiness.',
        'Any visible lumpy surfaces, wavy/mushy planes, unintentional dents, or pinched seams.'
      ),
      no_mesh_explosion_or_spikes: noulQ(
        'Strictly evaluate: Is the mesh 100% free of vertex spikes, collapsed creases, torn edges, or geometric artifacts?',
        'Clean, intact surface geometry throughout.',
        'Shows spikes, torn geometry, or collapsed mesh artifacts.'
      ),
      no_regression_from_previous_step: noulQ(
        'Strictly evaluate: Compared to the previous sculpting step (if attached), did this step strictly improve form fidelity toward the target design without regressing any previously solved proportions or cleanliness?',
        'Clear forward progress toward the target design with zero regression (or no prior step attached).',
        'Regressed in accuracy, symmetry, cleanliness, or proportions compared to the previous step.'
      ),
      has_severe_design_drift: noulQ(
        'Strictly evaluate: Did this step introduce anatomical distortion, wrong mass distribution, or noticeable drift away from the target design?',
        'Noticeable structural drift, mushy anatomy, or distortion requiring rollback/rework.',
        'Strictly on-model with accurate primary volume placement.'
      ),
      design_alignment: {
        type: 'score',
        instructions: 'Strictly rate Stage 2 primary-forms fidelity and clay plane control against the target design (reserve 4 for studio-grade precision).',
        criteria: [
          'Severely distorted or off-design primary volumes',
          'Clear volume, plane, or anatomy mismatches',
          'Recognizable forms but fails strict studio bar due to soft planes or proportion drift',
          'Strong, crisp primary volumes matching the design with only tiny (<2%) polish needed',
          'Studio-grade primary volumes and anatomical planes faithfully matching the target design'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'Under strict studio art-direction standards, should the sculpt advance from Stage 2 (Primary Forms) to Stage 3 (Secondary Features)?',
        criteria: SCULPT_STRICT_VERDICT_CRITERIA
      }
    }
  },
  'sculpt:secondary': {
    positiveNoul: [
      'secondary_features_match_design',
      'zero_cross_cleft_bleed_or_clipping',
      'proportions_preserved_under_detail',
      'no_mesh_explosion_or_spikes',
      'no_regression_from_previous_step'
    ],
    negativeNoul: ['has_severe_design_drift'],
    vetoPositive: ['secondary_features_match_design', 'zero_cross_cleft_bleed_or_clipping', 'proportions_preserved_under_detail', 'no_mesh_explosion_or_spikes'],
    vetoNegative: ['has_severe_design_drift'],
    scoreKeys: ['design_alignment'],
    strictReadyOnly: false,
    questions: {
      secondary_features_match_design: noulQ(
        'Strictly evaluate: Do all secondary features (eyes, eyelids, nose bridge/wings, lips, ears, hair clumps, garment folds, straps, and armor trims) tightly match the target design in placement, shape, and likeness?',
        'Every key secondary landmark, shape, and likeness cue closely matches the target design.',
        'Any secondary feature is missing, shifted, soft/undefined, or visually off-model relative to the target design.'
      ),
      zero_cross_cleft_bleed_or_clipping: noulQ(
        'Strictly evaluate: Are all tight boundaries (parted lips, eyelids, fingers, hair locks, and accessories) cleanly separated with strictly zero cross-cleft bleed or interpenetration?',
        'Crisp separation across all clefts and accessory seams with zero clipping or bleed.',
        'Any cross-cleft bleed, fused lips/eyelids/fingers, or mesh interpenetration.'
      ),
      proportions_preserved_under_detail: noulQ(
        'Strictly evaluate: Are the locked macro proportions and primary silhouette 100% preserved under secondary sculpting with zero unintended bloat or shrinkage?',
        'Primary proportions and silhouette remain strictly locked and faithful.',
        'Secondary sculpting distorted, bloated, or shrank the underlying proportions.'
      ),
      no_mesh_explosion_or_spikes: noulQ(
        'Strictly evaluate: Is the mesh 100% free of spikes, pinched poles, torn borders, or collapsed topology?',
        'Clean sculpted surface free of geometric breakdown.',
        'Contains visible spikes, pinching, or collapsed regions.'
      ),
      no_regression_from_previous_step: noulQ(
        'Strictly evaluate: Compared to the previous sculpting step (if attached), did this step cleanly advance likeness and secondary form clarity without regressing any prior work?',
        'Net improvement toward the target design with zero regression (or no prior step attached).',
        'Lost clarity, symmetry, or accuracy relative to the previous step.'
      ),
      has_severe_design_drift: noulQ(
        'Strictly evaluate: Did secondary sculpting weaken character likeness, fuse separated regions, or drift off-model?',
        'Off-model drift, weak likeness, or destructive clipping requiring rollback/rework.',
        'Strictly on-model and structurally clean.'
      ),
      design_alignment: {
        type: 'score',
        instructions: 'Strictly rate Stage 3 secondary-feature likeness, landmark precision, and boundary cleanliness against the target design.',
        criteria: [
          'Off-model or severely clipped secondary features',
          'Multiple misplaced, soft, or deformed secondary forms',
          'Recognizable features but fails strict studio bar due to likeness or cleanliness gaps',
          'High-fidelity likeness and clean secondary sculpting with only tiny (<2%) polish needed',
          'AAA studio-grade secondary features and crisp landmarks faithfully matching the target design'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'Under strict studio art-direction standards, should the sculpt advance from Stage 3 (Secondary Features) to Stage 4 (Tertiary Detail)?',
        criteria: SCULPT_STRICT_VERDICT_CRITERIA
      }
    }
  },
  'sculpt:detail': {
    positiveNoul: [
      'tertiary_details_match_design',
      'surface_clean_no_noise_or_pinching',
      'zero_cross_cleft_bleed_or_clipping',
      'no_regression_from_previous_step'
    ],
    negativeNoul: ['has_severe_design_drift'],
    vetoPositive: ['tertiary_details_match_design', 'surface_clean_no_noise_or_pinching', 'zero_cross_cleft_bleed_or_clipping', 'no_regression_from_previous_step'],
    vetoNegative: ['has_severe_design_drift'],
    scoreKeys: ['design_alignment'],
    strictReadyOnly: true,
    questions: {
      tertiary_details_match_design: noulQ(
        'Strictly evaluate: Do all fine creases, cloth tension folds, VDM stamps, edge bevels, and surface reliefs match the target design style, scale, and placement?',
        'Crisp, tasteful fine details that align exactly with the target design aesthetic and anatomy.',
        'Details are misplaced, noisy, overdone, muddy, or inconsistent with the target design.'
      ),
      surface_clean_no_noise_or_pinching: noulQ(
        'Strictly evaluate: Is the high-resolution surface completely free of voxel stair-stepping, brush chatter, orange-peel noise, pinching, spiking, or inverted normals?',
        'Pristine, crisp high-res clay surface with deliberate creases and clean smooth transitions.',
        'Any visible stair-stepping, brush chatter, pinching, faceting, or normal artifacts.'
      ),
      zero_cross_cleft_bleed_or_clipping: noulQ(
        'Strictly evaluate: Are delicate folds, lips, eyelids, ears, and layered accessories 100% free of cross-cleft bleed or self-intersection?',
        'Zero cross-cleft bleed or surface self-intersection.',
        'Fine sculpting caused bleeding across clefts or self-intersection.'
      ),
      no_regression_from_previous_step: noulQ(
        'Strictly evaluate: Compared to the previous sculpting step (if attached), did tertiary detailing sharpen realism/clarity without muddying or washing out any primary or secondary forms?',
        'Detail pass cleanly elevates the sculpt while preserving every prior form.',
        'Detail pass muddied, softened, or degraded prior forms.'
      ),
      has_severe_design_drift: noulQ(
        'Strictly evaluate: Did the detail pass damage surface quality, distort likeness, or introduce visible artifacts?',
        'Surface corruption, artifacting, or likeness degradation requiring rollback.',
        'Detail pass is pristine and strictly faithful to the target design.'
      ),
      design_alignment: {
        type: 'score',
        instructions: 'Strictly rate Stage 4 tertiary detail fidelity and high-resolution surface cleanliness (reserve 4 for pristine production polish).',
        criteria: [
          'Corrupted, noisy, or heavily artifacted surface',
          'Muddy, over-sculpted, or misplaced details with visible pinching',
          'Acceptable detail pass but fails strict studio polish bar',
          'Clean, faithful details with only minor refinement needed',
          'Pristine production-grade crisp tertiary details faithfully matching the target design'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'Under strict studio art-direction standards (production_ready required), should the sculpt advance from Stage 4 (Tertiary Detail) to Stage 5 (Final Delivery Gate)?',
        criteria: SCULPT_STRICT_VERDICT_CRITERIA
      }
    }
  },
  'sculpt:final': {
    positiveNoul: [
      'multi_view_matches_target_design',
      'anatomy_and_proportions_accurate',
      'zero_mesh_or_shading_artifacts',
      'surface_polish_and_materials_clean'
    ],
    negativeNoul: ['has_severe_design_drift'],
    vetoPositive: ['multi_view_matches_target_design', 'anatomy_and_proportions_accurate', 'zero_mesh_or_shading_artifacts', 'surface_polish_and_materials_clean'],
    vetoNegative: ['has_severe_design_drift'],
    scoreKeys: ['design_alignment'],
    strictReadyOnly: true,
    questions: {
      multi_view_matches_target_design: noulQ(
        'Strictly evaluate: Across every visible turnaround angle (front, 3/4, side, back), does the final sculpt faithfully and cohesively match the attached target design reference?',
        'Every visible angle is cohesive, on-model, and tightly faithful to the target design.',
        'Even one angle deviates noticeably in silhouette, depth, likeness, or detail from the target design.'
      ),
      anatomy_and_proportions_accurate: noulQ(
        'Strictly evaluate: Are final proportions, bilateral symmetry, grounded stance, and silhouette AAA commercial-grade and 100% faithful to the target brief?',
        'Proportions, symmetry, stance, and silhouette are studio-ready with zero visible flaws.',
        'Any remaining proportion, symmetry, stance, or anatomical flaw.'
      ),
      zero_mesh_or_shading_artifacts: noulQ(
        'Strictly evaluate: Is the final render 100% free of non-manifold seams, normal flips, clipping, pinching, spiking, faceting, or baked checkerboard/halo artifacts?',
        'Completely pristine geometry and shading with zero artifacts.',
        'Any visible mesh seam, normal flip, clipping, pinching, or rendering artifact.'
      ),
      surface_polish_and_materials_clean: noulQ(
        'Strictly evaluate: Are sculpted planes, creases, and clay/shaded materials crisp, balanced, and publication/commercial studio quality?',
        'Pristine, commercial studio-grade surface polish and presentation.',
        'Any muddy shading, uneven polish, soft/unrefined planes, or sub-commercial presentation.'
      ),
      has_severe_design_drift: noulQ(
        'Strictly evaluate: Does the final sculpt fall short of the targeted design or contain any ship-blocking visual/geometric defect?',
        'Ship-blocking design mismatch or quality defect.',
        'Strictly approved for commercial delivery with zero ship-blocking flaws.'
      ),
      design_alignment: {
        type: 'score',
        instructions: 'Strictly rate overall final sculpt fidelity to the target design and commercial AAA studio readiness (reserve 4 for ship-ready perfection).',
        criteria: [
          'Unusable or off-model final sculpt',
          'Clear likeness, proportion, or artifact issues',
          'Work-in-progress that fails strict commercial delivery bar',
          'Strong sculpt with minor polish still needed before ship',
          'Commercial AAA studio-grade final sculpt faithfully realizing the target design'
        ]
      },
      release_verdict: {
        type: 'choice',
        instructions: 'Under strict commercial delivery standards (production_ready required), is this final sculpt approved to ship?',
        criteria: SCULPT_STRICT_VERDICT_CRITERIA
      }
    }
  }
});

function readBridgeEnvKey() {
  const envFile = path.join(BRIDGE_HOME, '.env');
  if (!fs.existsSync(envFile)) return '';
  try {
    const raw = fs.readFileSync(envFile, 'utf8').replace(/^\uFEFF/, '');
    const parsed = parseEnv(raw);
    return String(parsed.GEMINI_API_KEY || '').trim();
  } catch {
    return '';
  }
}

export function resolveGeminiApiKey(explicitKey = '') {
  if (typeof explicitKey === 'string' && explicitKey.trim()) return explicitKey.trim();
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
    return process.env.GEMINI_API_KEY.trim();
  }
  const vaultKey = loadVaultEntry('GEMINI_API_KEY');
  if (vaultKey && vaultKey.trim()) return vaultKey.trim();
  const envKey = readBridgeEnvKey();
  if (envKey) return envKey;
  return '';
}

function extractKeyFromText(raw) {
  const cleaned = String(raw || '').replace(/^\uFEFF/, '');
  for (const pat of [KEY_LINE_PATTERN, HEADER_KEY_PATTERN, GOOGLE_KEY_PATTERN]) {
    const m = cleaned.match(pat);
    const val = (m && (m[1] || m[0])) ? String(m[1] || m[0]).trim() : '';
    if (val.length >= 20) return val;
  }
  return '';
}

export function importGoogleAiStudioKeyToVault(searchDir = process.env.WORKSPACE_ROOT || process.cwd()) {
  if (!fs.existsSync(searchDir)) {
    throw new Error(`Key search directory not found: ${searchDir}`);
  }
  const entries = fs.readdirSync(searchDir, { withFileTypes: true });
  const candidates = entries
    .filter((e) => e.isFile() && /^ai\s*studio.*\.txt$/i.test(e.name))
    .map((e) => path.join(searchDir, e.name));

  if (candidates.length === 0) {
    throw new Error(`No Google AI Studio key text file found in ${searchDir}`);
  }

  for (const filePath of candidates) {
    const buf = fs.readFileSync(filePath);
    const raw = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.toString('utf16le') : buf.toString('utf8');
    const extracted = extractKeyFromText(raw);
    if (extracted) {
      const saved = saveVaultEntry('GEMINI_API_KEY', extracted);
      return {
        ok: true,
        keyName: saved.keyName,
        updatedAt: saved.updatedAt,
        sourceFile: path.basename(filePath),
        keyLength: extracted.length
      };
    }
  }
  throw new Error(`Found candidate file(s) in ${searchDir} but no valid Google AI Studio key format was detected.`);
}

export async function uploadFileToGeminiFilesApi(filePath, mimeType, apiKey = '') {
  const key = resolveGeminiApiKey(apiKey);
  if (!key) throw new Error('GEMINI_API_KEY missing for Files API upload.');
  const buf = fs.readFileSync(filePath);
  const startRes = await fetch(GEMINI_FILES_UPLOAD_ENDPOINT, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(buf.length),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ file: { display_name: path.basename(filePath) } })
  });
  if (!startRes.ok) {
    throw new Error(`Files API start failed (${startRes.status}): ${await startRes.text()}`);
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('Files API did not return x-goog-upload-url header.');

  const finRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(buf.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize'
    },
    body: buf
  });
  const finText = await finRes.text();
  if (!finRes.ok) {
    throw new Error(`Files API finalize failed (${finRes.status}): ${finText}`);
  }
  const parsed = JSON.parse(finText);
  const uri = parsed?.file?.uri || parsed?.uri;
  if (!uri) throw new Error('Files API response missing file.uri');
  return uri;
}

export async function makeFileBlock(filePath, { resolution, processing, apiKey = '' } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const spec = MIME_BY_EXT[ext];
  if (!spec) {
    throw new Error(`Unsupported file extension for Decisions API: ${ext}`);
  }
  const stat = fs.statSync(filePath);
  const block = {
    type: spec.type,
    mime_type: spec.mime
  };
  if (stat.size > INLINE_MAX_BYTES) {
    block.uri = await uploadFileToGeminiFilesApi(filePath, spec.mime, apiKey);
  } else {
    block.data = fs.readFileSync(filePath).toString('base64');
  }
  if (resolution && ['image', 'video', 'document'].includes(spec.type)) {
    block.resolution = resolution;
  }
  if (processing && spec.type === 'document') {
    block.processing = processing;
  }
  return block;
}

export function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length
  };
}

function detectPresetForFile(filePath, requestedPreset = 'auto', hasEvidence = false) {
  if (requestedPreset && requestedPreset !== 'auto' && requestedPreset !== 'code:auto') {
    if (!DECISION_PRESETS[requestedPreset]) {
      throw new Error(`Unknown preset: ${requestedPreset}. Valid: ${Object.keys(DECISION_PRESETS).join(', ')}`);
    }
    return requestedPreset;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (hasEvidence && ['.md', '.txt', '.pdf', '.json', '.html'].includes(ext) && requestedPreset !== 'code:auto') {
    return 'source:validation';
  }
  if (ext === '.py') return 'code:python';
  if (['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'].includes(ext)) return 'code:js';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return 'visual:qa';
  if (['.wav', '.mp3', '.ogg', '.flac', '.m4a'].includes(ext)) return 'audio:qa';
  if (['.mp4', '.webm', '.mov'].includes(ext)) return 'video:qa';
  if (['.md', '.pdf'].includes(ext)) return hasEvidence ? 'source:validation' : 'article:concordance';
  return 'code:general';
}

function evaluateAuditAnswers(answers, presetSpec, { minScore = 85, minConfidence = 0.70 } = {}) {
  const parts = [];
  const failedChecks = [];
  const lowConfidenceChecks = [];
  let hardVeto = false;

  const vetoPos = new Set(presetSpec.vetoPositive || []);
  const vetoNeg = new Set(presetSpec.vetoNegative || []);

  for (const k of presetSpec.positiveNoul || []) {
    const ans = answers[k];
    if (typeof ans?.noul !== 'number') continue;
    parts.push(ans.noul);
    if (ans.noul < 0.5) {
      failedChecks.push({ check: k, expected: 'yes', probability: round4(ans.noul), confidence: round4(ans.confidence), veto: vetoPos.has(k) });
      if (vetoPos.has(k)) hardVeto = true;
    } else if (typeof ans.confidence === 'number' && ans.confidence < minConfidence) {
      lowConfidenceChecks.push({ check: k, type: 'noul', probability: round4(ans.noul), confidence: round4(ans.confidence), critical: vetoPos.has(k) });
    }
  }

  for (const k of presetSpec.negativeNoul || []) {
    const ans = answers[k];
    if (typeof ans?.noul !== 'number') continue;
    parts.push(1 - ans.noul);
    if (ans.noul >= 0.5) {
      failedChecks.push({ check: k, expected: 'no', probability: round4(ans.noul), confidence: round4(ans.confidence), veto: vetoNeg.has(k) });
      if (vetoNeg.has(k)) hardVeto = true;
    } else if (typeof ans.confidence === 'number' && ans.confidence < minConfidence) {
      lowConfidenceChecks.push({ check: k, type: 'noul', probability: round4(ans.noul), confidence: round4(ans.confidence), critical: vetoNeg.has(k) });
    }
  }

  for (const k of presetSpec.scoreKeys || []) {
    const ans = answers[k];
    const maxLevel = ans?.legend ? Math.max(1, Object.keys(ans.legend).length - 1) : 4;
    if (typeof ans?.score === 'number') {
      parts.push(Math.max(0, Math.min(1, ans.score / maxLevel)));
    }
    if (typeof ans?.confidence === 'number' && ans.confidence < minConfidence) {
      lowConfidenceChecks.push({ check: k, type: 'score', score: round4(ans.score), confidence: round4(ans.confidence), critical: false });
    }
  }

  const verdictAns = answers.release_verdict;
  const verdict = verdictAns?.choice || 'needs_work';
  const verdictBonus = {
    production_ready: 1.0,
    minor_fixes: 0.85,
    needs_work: 0.55,
    rejected: 0.15
  }[verdict] ?? 0.55;
  parts.push(verdictBonus);

  const avg = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
  const score = Math.round(avg * 1000) / 10;
  const gradeMap = {
    production_ready: 'READY',
    minor_fixes: 'MINOR_FIXES',
    needs_work: 'NEEDS_WORK',
    rejected: 'REJECTED'
  };
  const grade = gradeMap[verdict] || 'NEEDS_WORK';

  const hasCriticalUncertainty = lowConfidenceChecks.some((c) => c.critical);
  let status = 'VERIFIED_APPROVED';
  let passed = true;

  let nextAction = 'ADVANCE_NEXT_STEP';
  const strictGradeBlocked = Boolean(presetSpec.strictReadyOnly && grade !== 'READY');
  if (hardVeto || grade === 'REJECTED') {
    status = 'HALLUCINATION_BLOCKED';
    passed = false;
    nextAction = 'REVERT_AND_RESCULPT';
  } else if (score < minScore || grade === 'NEEDS_WORK' || strictGradeBlocked || failedChecks.length > 0) {
    status = 'ACTION_REQUIRED';
    passed = false;
    nextAction = 'REFINE_CURRENT_STEP';
  } else if (hasCriticalUncertainty) {
    status = 'ESCALATE_REVIEW';
    passed = false;
    nextAction = 'ESCALATE_HIGH_RES_REVIEW';
  }

  return { score, grade, status, passed, hardVeto, nextAction, failedChecks, lowConfidenceChecks };
}

function round4(n) {
  return typeof n === 'number' ? Math.round(n * 10000) / 10000 : n;
}

function appendLedgerEntry(entry, ledgerPath = DEFAULT_LEDGER_PATH) {
  try {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.appendFileSync(ledgerPath, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Non-fatal: do not block audit response if ledger is read-only
  }
}

export async function createDecision({
  input,
  questions,
  model = GEMINI_DECISION_MODEL,
  apiKey = '',
  endpoint = GEMINI_DECISIONS_ENDPOINT,
  timeoutMs = 20000
} = {}) {
  const key = resolveGeminiApiKey(apiKey);
  if (!key) {
    throw new Error('GEMINI_API_KEY not found in env, DPAPI vault, or .env. Run with --import-key first.');
  }
  if (!input || (Array.isArray(input) && input.length === 0)) {
    throw new Error('Decisions API requires non-empty input.');
  }
  if (!questions || typeof questions !== 'object' || Object.keys(questions).length === 0) {
    throw new Error('Decisions API requires a non-empty questions map.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  const startedAt = Date.now();
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': key,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model, input, questions }),
      signal: controller.signal
    });
    const latencyMs = Date.now() - startedAt;
    const text = await res.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
    if (!res.ok) {
      const msg = payload?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Gemini Decisions API error (${res.status}): ${msg}`);
    }
    return {
      ok: true,
      model,
      latencyMs,
      answers: payload.answers || {},
      usage: payload.usage || {}
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildPdfProcessing({ pages = '', layers = '' } = {}) {
  const pageOptions = {};
  if (pages) {
    const ranges = pages.split(',').map((s) => s.trim()).filter(Boolean);
    if (ranges.length) pageOptions.page_ranges = ranges;
  }
  if (layers) {
    const list = layers.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) pageOptions.content_layers = list;
  }
  return Object.keys(pageOptions).length ? { page_options: pageOptions } : undefined;
}

const DEFAULT_DECISION_CACHE_PATH = path.join(path.dirname(DEFAULT_LEDGER_PATH), 'decision-audit-cache.json');
const DEFAULT_DECISION_CACHE_TTL_MS = Math.max(60_000, Number(process.env.GEMINI_DECISION_CACHE_TTL_MS || 24 * 60 * 60 * 1000));
const MAX_DECISION_CACHE_ENTRIES = 500;
const inMemoryDecisionCache = new Map();

function stableCanonicalStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableCanonicalStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableCanonicalStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function computeDecisionRequestFingerprint({
  model = GEMINI_DECISION_MODEL,
  preset = '',
  subjectHash = '',
  evidenceHashes = [],
  prevStepMeta = null,
  stepGoal = '',
  resolvedTargetRes = '',
  resolvedEvRes = '',
  pdfProcessing = undefined,
  questions = {},
  minScore = 85,
  minConfidence = 0.70
} = {}) {
  const payload = {
    v: '2.2',
    model: String(model || ''),
    preset: String(preset || ''),
    subjectHash: String(subjectHash || ''),
    evidence: (evidenceHashes || []).map((e) => ({ file: e.file, sha256: e.sha256, bytes: e.bytes })),
    prevStep: prevStepMeta ? { file: prevStepMeta.file, sha256: prevStepMeta.sha256, bytes: prevStepMeta.bytes } : null,
    stepGoal: String(stepGoal || '').trim(),
    resolvedTargetRes: String(resolvedTargetRes || ''),
    resolvedEvRes: String(resolvedEvRes || ''),
    pdfProcessing: pdfProcessing || null,
    questions,
    minScore,
    minConfidence
  };
  return crypto.createHash('sha256').update(stableCanonicalStringify(payload), 'utf8').digest('hex');
}

function loadDecisionCache(cachePath = DEFAULT_DECISION_CACHE_PATH) {
  const resolved = path.resolve(cachePath);
  let store = inMemoryDecisionCache.get(resolved);
  if (!store) {
    store = {};
    try {
      if (fs.existsSync(resolved)) {
        const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) store = parsed;
      }
    } catch {}
    inMemoryDecisionCache.set(resolved, store);
  }
  return store;
}

function saveDecisionCache(store, cachePath = DEFAULT_DECISION_CACHE_PATH) {
  const resolved = path.resolve(cachePath);
  const keys = Object.keys(store);
  if (keys.length > MAX_DECISION_CACHE_ENTRIES) {
    keys
      .sort((a, b) => (store[a]?.storedAtMs || 0) - (store[b]?.storedAtMs || 0))
      .slice(0, keys.length - MAX_DECISION_CACHE_ENTRIES)
      .forEach((k) => { delete store[k]; });
  }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const tmp = `${resolved}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, resolved);
  } catch {
    // Non-fatal if cache path is read-only
  }
}

export function auditFileCacheClear(cachePath = DEFAULT_DECISION_CACHE_PATH) {
  const resolved = path.resolve(cachePath);
  inMemoryDecisionCache.delete(resolved);
  try { fs.rmSync(resolved, { force: true }); } catch {}
}

export async function auditFile(filePath, {
  preset = 'auto',
  evidencePaths = [],
  prevStepPath = '',
  stepGoal = '',
  minScore = null,
  minConfidence = null,
  receiptPath = '',
  resolution = '',
  evidenceResolution = '',
  pages = '',
  layers = '',
  logLedger = true,
  ledgerPath = DEFAULT_LEDGER_PATH,
  useCache = true,
  force = false,
  cachePath = DEFAULT_DECISION_CACHE_PATH,
  cacheTtlMs = DEFAULT_DECISION_CACHE_TTL_MS,
  decisionRunner = createDecision,
  model = GEMINI_DECISION_MODEL,
  apiKey = '',
  timeoutMs = 25000
} = {}) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Target file not found: ${absPath}`);
  }
  const resolvedPreset = detectPresetForFile(absPath, preset, evidencePaths.length > 0);
  const presetSpec = DECISION_PRESETS[resolvedPreset];
  const subjectHash = sha256File(absPath);
  const ext = path.extname(absPath).toLowerCase();
  const pdfProcessing = buildPdfProcessing({ pages, layers });
  const isSculptPreset = resolvedPreset.startsWith('sculpt:');
  const effectiveMinScore = (typeof minScore === 'number' && !Number.isNaN(minScore))
    ? minScore
    : (SCULPT_DEFAULT_MIN_SCORE[resolvedPreset] ?? 85);
  const effectiveMinConfidence = (typeof minConfidence === 'number' && !Number.isNaN(minConfidence))
    ? minConfidence
    : (isSculptPreset ? 0.80 : 0.70);
  const resolvedTargetRes = resolution || (isSculptPreset ? 'high' : 'medium');
  const resolvedEvRes = evidenceResolution || (isSculptPreset ? 'high' : 'low');

  const evidenceHashes = [];
  const absEvidencePaths = [];
  for (const evPath of evidencePaths) {
    const absEv = path.resolve(evPath);
    if (!fs.existsSync(absEv)) throw new Error(`Evidence file not found: ${absEv}`);
    const evHash = sha256File(absEv);
    evidenceHashes.push({ file: path.basename(absEv), sha256: evHash.sha256, bytes: evHash.bytes });
    absEvidencePaths.push(absEv);
  }

  let prevStepMeta = null;
  let absPrevStep = '';
  if (prevStepPath) {
    absPrevStep = path.resolve(prevStepPath);
    if (!fs.existsSync(absPrevStep)) throw new Error(`Previous step file not found: ${absPrevStep}`);
    const prevHash = sha256File(absPrevStep);
    prevStepMeta = { file: path.basename(absPrevStep), sha256: prevHash.sha256, bytes: prevHash.bytes };
  }

  const requestFingerprint = computeDecisionRequestFingerprint({
    model,
    preset: resolvedPreset,
    subjectHash: subjectHash.sha256,
    evidenceHashes,
    prevStepMeta,
    stepGoal,
    resolvedTargetRes,
    resolvedEvRes,
    pdfProcessing,
    questions: presetSpec.questions,
    minScore: effectiveMinScore,
    minConfidence: effectiveMinConfidence
  });

  if (useCache && !force) {
    const store = loadDecisionCache(cachePath);
    const cachedEntry = store[requestFingerprint];
    if (cachedEntry?.result && (Date.now() - Number(cachedEntry.storedAtMs || 0)) <= Math.max(0, Number(cacheTtlMs))) {
      const cachedResult = {
        ...cachedEntry.result,
        subject: {
          ...cachedEntry.result.subject,
          path: absPath,
          file: path.basename(absPath)
        },
        cached: true,
        cachedAt: cachedEntry.storedAt,
        latencyMs: 0,
        requestFingerprint
      };
      if (receiptPath) {
        const absReceipt = path.resolve(receiptPath);
        fs.mkdirSync(path.dirname(absReceipt), { recursive: true });
        fs.writeFileSync(absReceipt, JSON.stringify(cachedResult, null, 2) + '\n', 'utf8');
        cachedResult.receiptPath = absReceipt;
      }
      return cachedResult;
    }
  }

  const blocks = [];
  if (stepGoal && String(stepGoal).trim()) {
    blocks.push({ type: 'text', text: `=== STEP GOAL / DESIGN BRIEF ===\n${String(stepGoal).trim()}\n` });
  }

  for (const absEv of absEvidencePaths) {
    const evExt = path.extname(absEv).toLowerCase();
    const evHeader = isSculptPreset
      ? `\n=== TARGET DESIGN REFERENCE (GROUND TRUTH): ${path.basename(absEv)} ===\n`
      : `\n=== GROUND-TRUTH SOURCE EVIDENCE: ${path.basename(absEv)} ===\n`;
    if (MIME_BY_EXT[evExt]) {
      blocks.push({ type: 'text', text: evHeader });
      blocks.push(await makeFileBlock(absEv, { resolution: resolvedEvRes, processing: pdfProcessing, apiKey }));
    } else {
      const evText = fs.readFileSync(absEv, 'utf8');
      blocks.push({ type: 'text', text: `${evHeader}${evText}\n` });
    }
  }

  if (absPrevStep) {
    const prevExt = path.extname(absPrevStep).toLowerCase();
    blocks.push({ type: 'text', text: `\n=== PREVIOUS STEP (BEFORE THIS EDIT): ${path.basename(absPrevStep)} ===\n` });
    if (MIME_BY_EXT[prevExt]) {
      blocks.push(await makeFileBlock(absPrevStep, { resolution: resolvedEvRes, processing: pdfProcessing, apiKey }));
    } else {
      blocks.push({ type: 'text', text: fs.readFileSync(absPrevStep, 'utf8') + '\n' });
    }
  }

  if (MIME_BY_EXT[ext]) {
    blocks.push({ type: 'text', text: `\n=== TARGET OUTPUT TO VALIDATE: ${path.basename(absPath)} (preset: ${resolvedPreset}) ===\n` });
    blocks.push(await makeFileBlock(absPath, { resolution: resolvedTargetRes, processing: pdfProcessing, apiKey }));
  } else {
    const content = fs.readFileSync(absPath, 'utf8');
    blocks.push({ type: 'text', text: `\n=== TARGET OUTPUT TO VALIDATE: ${path.basename(absPath)} (preset: ${resolvedPreset}) ===\n${content}\n` });
  }

  const decision = await decisionRunner({
    input: blocks,
    questions: presetSpec.questions,
    model,
    apiKey,
    timeoutMs
  });

  const evalSummary = evaluateAuditAnswers(decision.answers, presetSpec, { minScore: effectiveMinScore, minConfidence: effectiveMinConfidence });
  const result = {
    ok: true,
    engine: 'gemini-decision-2',
    version: '2.2',
    model: decision.model,
    preset: resolvedPreset,
    auditedAt: new Date().toISOString(),
    latencyMs: decision.latencyMs,
    cached: false,
    requestFingerprint,
    subject: {
      path: absPath,
      file: path.basename(absPath),
      sha256: subjectHash.sha256,
      bytes: subjectHash.bytes
    },
    evidence: evidenceHashes,
    ...(prevStepMeta ? { previousStep: prevStepMeta } : {}),
    ...(stepGoal ? { stepGoal: String(stepGoal).trim() } : {}),
    score: evalSummary.score,
    minScore: effectiveMinScore,
    minConfidence: effectiveMinConfidence,
    grade: evalSummary.grade,
    status: evalSummary.status,
    passed: evalSummary.passed,
    hardVeto: evalSummary.hardVeto,
    nextAction: evalSummary.nextAction,
    failedChecks: evalSummary.failedChecks,
    lowConfidenceChecks: evalSummary.lowConfidenceChecks,
    answers: decision.answers,
    usage: decision.usage
  };

  if (useCache) {
    const store = loadDecisionCache(cachePath);
    store[requestFingerprint] = {
      storedAt: result.auditedAt,
      storedAtMs: Date.now(),
      result
    };
    saveDecisionCache(store, cachePath);
  }

  if (logLedger) {
    appendLedgerEntry({
      auditedAt: result.auditedAt,
      model: result.model,
      preset: result.preset,
      file: result.subject.file,
      sha256: result.subject.sha256,
      requestFingerprint,
      evidenceCount: evidenceHashes.length,
      evidenceHashes: evidenceHashes.map((e) => ({ file: e.file, sha256: e.sha256 })),
      ...(prevStepMeta ? { prevStepSha256: prevStepMeta.sha256 } : {}),
      score: result.score,
      grade: result.grade,
      status: result.status,
      passed: result.passed,
      failedChecks: result.failedChecks.map((f) => f.check),
      latencyMs: result.latencyMs,
      inputTokens: result.usage?.total_input_tokens ?? null,
      outputTokens: result.usage?.total_output_tokens ?? 0
    }, ledgerPath);
  }

  if (receiptPath) {
    const absReceipt = path.resolve(receiptPath);
    fs.mkdirSync(path.dirname(absReceipt), { recursive: true });
    fs.writeFileSync(absReceipt, JSON.stringify(result, null, 2) + '\n', 'utf8');
    result.receiptPath = absReceipt;
  }
  return result;
}

export async function rankCandidates(candidatePaths, {
  preset = 'auto',
  evidencePaths = [],
  prevStepPath = '',
  stepGoal = '',
  minScore = 85,
  minConfidence = 0.70,
  resolution = 'medium',
  evidenceResolution = '',
  useCache = true,
  force = false,
  cachePath = DEFAULT_DECISION_CACHE_PATH,
  cacheTtlMs = DEFAULT_DECISION_CACHE_TTL_MS,
  decisionRunner = createDecision,
  model = GEMINI_DECISION_MODEL,
  apiKey = ''
} = {}) {
  if (!Array.isArray(candidatePaths) || candidatePaths.length < 2) {
    throw new Error('rankCandidates requires at least 2 candidate file paths.');
  }
  const results = await Promise.all(
    candidatePaths.map((cp) => auditFile(cp, {
      preset,
      evidencePaths,
      prevStepPath,
      stepGoal,
      minScore,
      minConfidence,
      resolution,
      evidenceResolution,
      logLedger: false,
      useCache,
      force,
      cachePath,
      cacheTtlMs,
      decisionRunner,
      model,
      apiKey
    }))
  );
  const ranked = results
    .map((r) => ({
      file: r.subject.file,
      path: r.subject.path,
      sha256: r.subject.sha256,
      score: r.score,
      grade: r.grade,
      status: r.status,
      passed: r.passed,
      failedChecks: r.failedChecks,
      lowConfidenceChecks: r.lowConfidenceChecks,
      latencyMs: r.latencyMs
    }))
    .sort((a, b) => (Number(b.passed) - Number(a.passed)) || (b.score - a.score));

  return {
    ok: true,
    engine: 'gemini-decision-2',
    winner: ranked[0],
    rankings: ranked
  };
}

export async function classifyMediaWithDecision(filePath, {
  categories = [],
  categoryDescriptions = {},
  ocrSnippet = '',
  contextHint = '',
  resolution = 'medium',
  model = GEMINI_DECISION_MODEL,
  apiKey = '',
  endpoint = GEMINI_DECISIONS_ENDPOINT,
  timeoutMs = 20000
} = {}) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Target media file not found: ${absPath}`);
  }
  const cleanCats = [...new Set((categories || []).map((c) => String(c || '').trim()).filter(Boolean))];
  if (cleanCats.length < 2) {
    throw new Error('classifyMediaWithDecision requires at least 2 candidate categories.');
  }
  const keyToCat = {};
  const criteria = {};
  cleanCats.forEach((cat, idx) => {
    const safeSlug = cat.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
    const key = `cat_${idx}_${safeSlug || idx}`;
    keyToCat[key] = cat;
    const customDesc = categoryDescriptions && typeof categoryDescriptions[cat] === 'string' && categoryDescriptions[cat].trim()
      ? categoryDescriptions[cat].trim()
      : `Media item primarily belongs to the "${cat}" category based on visual subject, layout, and text content.`;
    criteria[key] = customDesc;
  });

  const subjectHash = sha256File(absPath);
  const blocks = [];
  if (contextHint && String(contextHint).trim()) {
    blocks.push({ type: 'text', text: `=== CURATION CONTEXT ===\n${String(contextHint).trim().slice(0, 1200)}\n` });
  }
  if (ocrSnippet && String(ocrSnippet).trim()) {
    blocks.push({ type: 'text', text: `=== LOCAL 100%-RES OCR EXTRACT ===\n${String(ocrSnippet).trim().slice(0, 1600)}\n` });
  }
  blocks.push({ type: 'text', text: `\n=== MEDIA ITEM TO CLASSIFY: ${path.basename(absPath)} ===\n` });
  blocks.push(await makeFileBlock(absPath, { resolution, apiKey }));

  const decision = await createDecision({
    input: blocks,
    questions: {
      primary_category: {
        type: 'choice',
        instructions: 'Select the single most accurate category for this image or media item.',
        criteria
      },
      unusable_or_corrupt: noulQ(
        'Is this image severely blurry, completely blank/corrupt, or visually unusable for normal keeping?',
        'Image is severely out-of-focus, motion-blurred beyond legibility, blank, or corrupted.',
        'Image is visually legible, sharp enough for its purpose, and intact.'
      )
    },
    model,
    apiKey,
    endpoint,
    timeoutMs
  });

  const catAns = decision.answers?.primary_category || {};
  const chosenKey = catAns.choice && keyToCat[catAns.choice] ? catAns.choice : Object.keys(keyToCat)[0];
  const chosenCategory = keyToCat[chosenKey];
  const rawDist = catAns.distribution || catAns.probabilities || {};
  const mappedScores = {};
  for (const [k, label] of Object.entries(keyToCat)) {
    if (typeof rawDist[k] === 'number') mappedScores[label] = round4(rawDist[k]);
  }
  const sortedProbs = Object.values(mappedScores).sort((a, b) => b - a);
  const topConf = typeof catAns.confidence === 'number'
    ? round4(catAns.confidence)
    : (sortedProbs[0] ?? 0.85);
  const margin = sortedProbs.length >= 2 ? round4(sortedProbs[0] - sortedProbs[1]) : topConf;
  const unusableAns = decision.answers?.unusable_or_corrupt || {};
  const isUnusable = typeof unusableAns.noul === 'number' && unusableAns.noul >= 0.65;

  return {
    ok: true,
    engine: 'gemini-decision-2',
    model: decision.model,
    latencyMs: decision.latencyMs,
    sha256: subjectHash.sha256,
    category: chosenCategory,
    confidence: topConf,
    top2Margin: margin,
    scores: Object.keys(mappedScores).length ? mappedScores : { [chosenCategory]: topConf },
    isUnusable,
    unusableProb: typeof unusableAns.noul === 'number' ? round4(unusableAns.noul) : 0,
    usage: decision.usage
  };
}

function getArgValues(args, flag) {
  const vals = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) vals.push(args[i + 1]);
  }
  return vals;
}

async function runCli() {
  const args = process.argv.slice(2);
  const out = {};

  if (args.includes('--import-key')) {
    const dir = getArgValues(args, '--dir')[0] || process.env.WORKSPACE_ROOT || process.cwd();
    out.vaultImport = importGoogleAiStudioKeyToVault(dir);
  }

  const auditTarget = getArgValues(args, '--audit')[0];
  if (auditTarget) {
    const preset = getArgValues(args, '--preset')[0] || 'auto';
    const evidencePaths = getArgValues(args, '--evidence');
    const prevStepPath = getArgValues(args, '--prev')[0] || '';
    const stepGoal = getArgValues(args, '--goal')[0] || '';
    const minScoreRaw = getArgValues(args, '--min-score')[0];
    const minScore = minScoreRaw ? Number(minScoreRaw) : null;
    const minConfRaw = getArgValues(args, '--min-confidence')[0];
    const minConfidence = minConfRaw ? Number(minConfRaw) : null;
    const receiptPath = getArgValues(args, '--receipt')[0] || '';
    const resolution = getArgValues(args, '--resolution')[0] || '';
    const evidenceResolution = getArgValues(args, '--evidence-resolution')[0] || '';
    const pages = getArgValues(args, '--pages')[0] || '';
    const layers = getArgValues(args, '--layers')[0] || '';
    const force = args.includes('--force');
    const useCache = !args.includes('--no-cache');
    out.audit = await auditFile(auditTarget, {
      preset,
      evidencePaths,
      prevStepPath,
      stepGoal,
      minScore,
      minConfidence,
      receiptPath,
      resolution,
      evidenceResolution,
      pages,
      layers,
      force,
      useCache
    });
  }

  const rankTargets = getArgValues(args, '--rank');
  if (rankTargets.length >= 2) {
    const preset = getArgValues(args, '--preset')[0] || 'auto';
    const evidencePaths = getArgValues(args, '--evidence');
    const prevStepPath = getArgValues(args, '--prev')[0] || '';
    const stepGoal = getArgValues(args, '--goal')[0] || '';
    const resolution = getArgValues(args, '--resolution')[0] || 'medium';
    const evidenceResolution = getArgValues(args, '--evidence-resolution')[0] || '';
    const force = args.includes('--force');
    const useCache = !args.includes('--no-cache');
    out.ranking = await rankCandidates(rankTargets, {
      preset,
      evidencePaths,
      prevStepPath,
      stepGoal,
      resolution,
      evidenceResolution,
      force,
      useCache
    });
  }

  if (args.includes('--test')) {
    out.liveTest = await createDecision({
      model: GEMINI_DECISION_MODEL,
      input: 'The workstation GPU temperature reached 89C during a 30-second Blender render, but the render completed without crashing.',
      questions: {
        render_succeeded: noulQ(
          'Did the render finish without crashing?',
          'The render completed successfully with no crash.',
          'The render crashed or failed to complete.'
        ),
        recommended_action: {
          type: 'choice',
          instructions: 'What is the most appropriate next action for the operator?',
          criteria: {
            continue_monitoring: 'Task succeeded; monitor thermals or adjust fan curve.',
            abort_immediately: 'Critical failure or crash requiring immediate shutdown.',
            ignore_completely: 'No thermal or operational signal worth noting.'
          }
        },
        thermal_severity: {
          type: 'score',
          instructions: 'Rate the thermal concern level of this event.',
          criteria: [
            'Normal operating temperature',
            'Warm but acceptable under load',
            'High temperature needing fan/cooling attention',
            'Critical thermal emergency causing failure'
          ]
        }
      }
    });
  }

  const jsonPayload = getArgValues(args, '--json')[0];
  if (jsonPayload) {
    const req = JSON.parse(jsonPayload);
    out.decision = await createDecision(req);
  }

  if (args.includes('--status') || Object.keys(out).length === 0) {
    console.log(JSON.stringify({
      usage: 'node src/mesh/gemini-decision.mjs [--status] [--import-key] [--test] [--audit <file> --preset source:validation|article:concordance|code:auto|visual:qa|audio:qa|video:qa|sculpt:blockout|sculpt:primary|sculpt:secondary|sculpt:detail|sculpt:final --evidence <src> [--prev <prev.png>] [--goal "<text>"] --min-score 85 --min-confidence 0.70 --pages 1-10 --resolution medium --evidence-resolution medium --receipt <path>] [--rank <a.png> --rank <b.png>] [--json ...]',
      model: GEMINI_DECISION_MODEL,
      endpoint: GEMINI_DECISIONS_ENDPOINT,
      presets: Object.keys(DECISION_PRESETS),
      keyConfigured: Boolean(resolveGeminiApiKey())
    }, null, 2));
    return;
  }

  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
    process.exit(1);
  });
}
