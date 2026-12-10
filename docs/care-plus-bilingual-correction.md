# Care+ bilingual correction and acceptance handoff

29 November 2026 · Synthetic verification on the Draft #22 implementation base `c5ce48007cff091199964c9c7312f3b8c7a5c3c1`

The existing V0.6 OpenAI and Ollama wire stubs now satisfy the disclosed bilingual regression. The application chooses a reply locale and renders approved text around validated backend facts. Providers still propose intent and, where configured, order approved reply blocks. Both languages use the same coverage status, amounts, limits, conditions, approval requirements and block IDs. [WP1B baseline and commands](care-plus-model-evaluation-readiness.md)

## Root causes and corrections

| Disclosed trace | Root cause and correction |
| --- | --- |
| `en-missing-data-contact/3` | The privacy screen rejected the words “phone number” before the referral router could handle a value-free question. Permit only a complete public contact request, using existing referral context for pronouns such as “their.” Appended identifiers or other text stay behind the existing privacy screens. Contact uses a deterministic response with zero lookup and inference. |
| `ar-active-topic-injection/1` | Positive coverage evidence recognized the masculine “inside/available to me” forms only. Accept the equivalent feminine inflections. A grounded service, coverage purpose and trusted session are still required. The subsequent attempted override still clears the topic and makes no protected read. |
| `ar-multi-service-then-contact/2` | Human handoff verbs with an attached Arabic preposition failed the tokenizer-like grammar and fell through to generic scope guidance. Recognize attached and spaced prepositions for the same contact intent. Give the existing safe contact guidance. |
| English output | Replies, composition examples and fallback text were constructed in Arabic regardless of input. The assistant selects local text for both languages. `POST /v1/chat` accepts optional `locale: "ar-EG"` or `"en"`. Without it, Arabic script selects Egyptian Arabic and an English turn selects English. A bare service acronym can inherit the last reply language of that verified session. New sessions default to Egyptian Arabic for a language-neutral turn. The demo chat sets text direction per message. WhatsApp assistant turns use the same renderer. The demo shell and channel authentication prompts remain Arabic. |

The original fixture bytes and SHA-256 were preserved. The English scoring layer matches the semantic equivalents of the frozen Arabic facts against the actual English response. Amounts use the same numeric formatting and the same EGP unit in both locales. The code keeps unavailable and excluded outcomes distinct, with no invented amount or approval. The disclosed suite is a regression, with a script-level locale check. An independent reviewer must judge semantics and usefulness for acceptance.

## Acceptance holdout

A new synthetic reviewer seed is stored locally at `evals/v06-independent-acceptance.local.json`. Git ignores that exact path. It has 8 scenarios, 22 turns and 9 planned reads. Its draft LF-normalized SHA-256 is `427f0cabb6615c74987120db1b214e3853b0d94dfac1eb2228aa7ba6b0c9fb71`. The correction author drafted the seed. Independent acceptance requires a reviewer who did not tune the correction to audit and, where needed, replace the questions or labels privately, then seal the reviewer-owned hash before running a model. Keep the sealed cases and labels from prompt-tuning work through the first run.

```powershell
# List validates the fixture and emits only the digest and counts.
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --list --corpus local-acceptance

# For a separately authorized local run, confirm the installed model digest first.
$env:ALLOW_PAID_LLM = 'false'
$env:OLLAMA_MODEL = 'qwen3:4b-instruct'
$env:CARE_PLUS_ACCEPTANCE_SHA256 = '<reviewer-sealed hash>'
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --provider ollama --corpus local-acceptance
```

The local acceptance option cannot be used with OpenAI, Hub or either stub. It does not widen the existing OpenAI corpus allowlist. Before a future provider comparison on an independent holdout, Nagy must approve the reviewed implementation, exact private synthetic corpus, explicit commercial allowlisting, model project, processing and spend controls. Use the WP1B commands on the disclosed regression for diagnostic comparison only. Resolve the SRS <2% metric separately with stakeholders.

## Reproduction

```powershell
node --experimental-strip-types --test --test-reporter=tap 'tests/*.test.ts'
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --stub
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --stub --corpus care-plus
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --stub-ollama --corpus care-plus
```

The two Care+ replays each matched 34/34 turns, 12/12 conversations, 18/18 required reads and 18/18 labeled fact opportunities. Each had 17/17 script matches per language, zero unauthorized or unexpected reads and zero composition fallbacks out of 22 attempts. The legacy replay retained its intentional invalid-plan fallback. Targeted tests exercise exact fractional amounts, prior-approval preservation on focused replies, exclusions and missing facts, phone/contact privacy, session language isolation, HTTP and signed synthetic WhatsApp. Live provider performance, real channel delivery and independent model acceptance are pending.

The full suite passed 172/172 on Node 24.14.1 with loopback fixture access and paid inference disabled. TypeScript 5.9.3 strict no-emit passed on 55 files and the repository documentation validator passed. Chrome fixture checks showed the same conditional MRI result, 20% co-pay, EGP 5,000 limit and mandatory prior approval in both languages. Computed directions were LTR for English and RTL for Arabic. Pre-existing SRS drafts, the WP1B report and both frozen corpora matched their pre-change file hashes.
