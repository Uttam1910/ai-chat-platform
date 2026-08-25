import { z } from 'zod';

export const uuidParam = z.object({ id: z.string().uuid('Invalid identifier.') });

export const listConversationsQuery = z.object({
  filter: z.enum(['all', 'pinned', 'archived']).default('all'),
  projectId: z.string().uuid().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const createConversationBody = z.object({
  title: z.string().trim().max(200).optional(),
  modelId: z.string().max(120).optional(),
  projectId: z.string().uuid().nullish(),
  systemPrompt: z.string().max(8000).nullish(),
});

export const updateConversationBody = z
  .object({
    title: z.string().trim().min(1, 'A title cannot be empty.').max(200).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    modelId: z.string().max(120).nullable().optional(),
    systemPrompt: z.string().max(8000).nullable().optional(),
    projectId: z.string().uuid().nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const listMessagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().optional(),
});

export const exportQuery = z.object({
  format: z.enum(['markdown', 'json']).default('markdown'),
});

export const createProjectBody = z.object({
  name: z.string().trim().min(1).max(80),
  color: z.enum(['slate', 'indigo', 'violet', 'emerald', 'amber', 'rose', 'sky']).default('slate'),
  systemPrompt: z.string().max(8000).nullish(),
});

export const updateProjectBody = createProjectBody.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: 'Provide at least one field to update.' },
);
