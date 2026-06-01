import { z } from "zod";

export const getRoadmapArgsSchema = z
  .object({
    roadmap_id: z.string().min(1),
  })
  .strict();

export const searchKbArgsSchema = z
  .object({
    query: z.string().min(1),
  })
  .strict();

export const updateRoadmapMonthArgsSchema = z
  .object({
    roadmap_id: z.string().min(1),
    month: z.number().int().min(1).max(12),
    title: z.string().min(1),
    activities: z.array(z.string()),
    confirmed: z.boolean(),
  })
  .strict();

export const finishArgsSchema = z
  .object({
    message: z.string().min(1),
  })
  .strict();

export type UpdateRoadmapMonthArgs = z.infer<typeof updateRoadmapMonthArgsSchema>;
