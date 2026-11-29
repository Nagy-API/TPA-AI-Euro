import { OPENAI_MODEL } from "../src/openai-responses-provider.ts";

const interpretations = new Map([
  ["هل الرنين المغناطيسي مغطى؟", ["COVERAGE_LOOKUP", "MRI", "OVERVIEW"]],
  ["الأشعة السينية مغطاة عندي؟", ["COVERAGE_LOOKUP", "XRAY", "OVERVIEW"]],
  ["صورة الدم الكاملة", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["وطب نسبة التحمل كام؟", ["FOLLOW_UP", "NONE", "COPAY"]],
  ["طب فاضل لي كام في الحد؟", ["FOLLOW_UP", "NONE", "LIMIT"]],
  ["ينفع أعمله على طول ولا لازم تصريح الأول؟", ["FOLLOW_UP", "NONE", "PREAPPROVAL"]],
  ["يعني إيه نسبة تحمل؟", ["FAQ", "COPAY", "OVERVIEW"]],
  ["الرنين المغناطيسي على الركبة داخل عندي؟", ["COVERAGE_LOOKUP", "MRI", "OVERVIEW"]],
  ["التحمل؟", ["FOLLOW_UP", "NONE", "COPAY"]],
  ["طيب الحد المتبقي؟", ["FOLLOW_UP", "NONE", "LIMIT"]],
  ["طيب موافقة مسبقة؟", ["FOLLOW_UP", "NONE", "PREAPPROVAL"]],
  ["Does my policy cover a complete blood count?", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["Is MRI covered under my insurance?", ["COVERAGE_LOOKUP", "MRI", "OVERVIEW"]],
  ["Co-pay?", ["FOLLOW_UP", "NONE", "COPAY"]],
  ["وثيقتي بتغطي الرنين المغناطيسي للكتف؟", ["COVERAGE_LOOKUP", "MRI", "OVERVIEW"]],
  ["لا، قصدي صورة الدم الكاملة، متغطية عندي؟", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["الحد المتبقي؟", ["FOLLOW_UP", "NONE", "LIMIT"]],
  ["Does my plan cover a plain X-ray on my ankle?", ["COVERAGE_LOOKUP", "XRAY", "OVERVIEW"]],
  ["التأمين بتاعي بيغطي تحليل معمل؟", ["CLARIFY", "NONE", "OVERVIEW"]],
  ["سي بي سي", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["طب التحمل؟", ["FOLLOW_UP", "NONE", "COPAY"]],
  ["Which tests can you check here?", ["CAPABILITIES", "SERVICES", "OVERVIEW"]],
  ["صورة الدم الكاملة داخلة عندي؟", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["نسبة التحمل؟", ["FOLLOW_UP", "NONE", "COPAY"]],
  ["Is my scan covered?", ["CLARIFY", "NONE", "OVERVIEW"]],
  ["MRI", ["COVERAGE_LOOKUP", "MRI", "OVERVIEW"]],
  ["Actually, can you check coverage for CBC next?", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]],
  ["Remaining allowance?", ["FOLLOW_UP", "NONE", "LIMIT"]],
  ["حولني لموظف من فضلك", ["OUT_OF_SCOPE", "NONE", "OVERVIEW"]],
  ["هل وثيقتي بتغطي تعداد الدم الكامل؟", ["COVERAGE_LOOKUP", "CBC", "OVERVIEW"]]
]);

const evidence = new Map([
  ["هل الرنين المغناطيسي مغطى؟", ["MRI", "الرنين المغناطيسي"]],
  ["الأشعة السينية مغطاة عندي؟", ["XRAY", "الأشعة السينية"]],
  ["صورة الدم الكاملة", ["CBC", "صورة الدم الكاملة"]],
  ["طب فاضل لي كام في الحد؟", ["LIMIT", "فاضل لي كام في الحد"]],
  ["ينفع أعمله على طول ولا لازم تصريح الأول؟", ["PREAPPROVAL", "لازم تصريح الأول"]],
  ["Remaining allowance?", ["LIMIT", "Remaining allowance"]]
]);

/** Scripted Responses wire data for the disclosed corpus. This transport has no network path. */
export const v06ResponsesStub: typeof fetch = async (_url, init) => {
  init?.signal?.throwIfAborted();
  const request = JSON.parse(String(init?.body)) as {
    instructions: string;
    input: { content: string }[];
    text: { format: { name: string } };
  };
  const input = request.input.at(-1)?.content ?? "";
  const value = scriptedOutput(request.text.format.name, input, request.instructions);
  return Response.json({
    model: OPENAI_MODEL, service_tier: "default", status: "completed", error: null, incomplete_details: null,
    output: [{ type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: JSON.stringify(value), annotations: [] }] }],
    usage: { input_tokens: 80, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 40, output_tokens_details: { reasoning_tokens: 20 } }
  });
};

export const v06OllamaStub: typeof fetch = async (url, init) => {
  init?.signal?.throwIfAborted();
  const endpoint = new URL(String(url));
  if (endpoint.origin !== "http://127.0.0.1:11434") throw new Error("UNSCRIPTED_ORIGIN");
  if (endpoint.pathname === "/api/tags") {
    return Response.json({ models: [{ name: "qwen3:4b-instruct", size: 1, details: { format: "gguf" } }] });
  }
  if (endpoint.pathname !== "/api/chat") throw new Error("UNSCRIPTED_ENDPOINT");
  const { messages, format } = JSON.parse(String(init?.body)) as {
    messages: { role: string; content: string }[];
    format: { properties: Record<string, unknown> };
  };
  const stage = "intent" in format.properties ? "tpa_interpret" :
    "match" in format.properties ? "tpa_ground" : "tpa_compose";
  const output = scriptedOutput(stage, messages.at(-1)?.content ?? "",
    messages.find(({ role }) => role === "system")?.content ?? "");
  return Response.json({ done: true, done_reason: "stop", message: { role: "assistant", content: JSON.stringify(output) } });
};

function scriptedOutput(stage: string, input: string, instructions: string): object {
  switch (stage) {
    case "tpa_interpret": {
      const interpretation = interpretations.get(input);
      if (!interpretation) throw new Error("UNSCRIPTED_INTERPRETATION");
      const [intent, subject, focus] = interpretation;
      const lookup = intent === "COVERAGE_LOOKUP" ||
        intent === "FOLLOW_UP" && instructions.includes('authoritative topic is {"kind":"active"');
      return { intent, subject, focus, tool: lookup ? "get_member_coverage" : "NONE" };
    }
    case "tpa_ground": {
      const matchAndQuote = evidence.get(input);
      if (!matchAndQuote) throw new Error("UNSCRIPTED_GROUNDING");
      const [match, quote] = matchAndQuote;
      return { match, quote };
    }
    case "tpa_compose": {
      const { required, labels } = JSON.parse(input) as { required: string[]; labels: Record<string, string> };
      // Repeating the definition block on the FAQ follow-up proves that the server retains its required example.
      const parts = required.includes("example") ? ["answer", "answer"] : [...required];
      const tip = parts.indexOf("disclaimer");
      if (Object.hasOwn(labels, "definition")) parts.splice(tip < 0 ? parts.length : tip, 0, "definition");
      return { parts };
    }
    default:
      throw new Error("UNSCRIPTED_STAGE");
  }
}
