export const RAW_DIAGNOSTIC_EVIDENCE_DISABLED = "DIAGNOSTIC_EVIDENCE_DISABLED";

export function rejectRawDiagnosticEvidence(): never {
  throw new Error(RAW_DIAGNOSTIC_EVIDENCE_DISABLED);
}

export function requireSanitizedEvaluation(args: readonly string[], env: NodeJS.ProcessEnv): void {
  if (args.some((arg) => /^--diagnostic-evidence(?:=|$)/iu.test(arg)) ||
      Object.hasOwn(env, "CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256")) {
    rejectRawDiagnosticEvidence();
  }
}
