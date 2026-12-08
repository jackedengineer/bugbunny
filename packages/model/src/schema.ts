import { z } from "zod";

/**
 * The JSON schema a provider is sent for a zod schema. One function, so the
 * cost bound counts the same schema the adapter sends.
 */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema);
}
