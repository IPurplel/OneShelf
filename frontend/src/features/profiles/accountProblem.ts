import { ApiError } from "@/api/client";

/** Which field a refusal is about, so that its sentence stands under that field. */
export function fieldOf(error: unknown): "name" | "password" | "current" | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case "NAME_TAKEN": case "INVALID_PROFILE": return "name";
    case "INVALID_PASSWORD": return "password";
    case "WRONG_PASSWORD": return "current";
    default: return null;
  }
}
