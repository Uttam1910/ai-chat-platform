import type { ThemePreference, UserSettings } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { resolveModel } from '../../ai/services/model-catalog.service.js';

export interface SettingsDTO {
  theme: ThemePreference;
  defaultModelId: string | null;
  systemPrompt: string | null;
  temperature: number | null;
  sendOnEnter: boolean;
  showTokenUsage: boolean;
  reducedMotion: boolean;
}

function serialize(settings: UserSettings): SettingsDTO {
  return {
    theme: settings.theme,
    defaultModelId: settings.defaultModelId,
    systemPrompt: settings.systemPrompt,
    temperature: settings.temperature,
    sendOnEnter: settings.sendOnEnter,
    showTokenUsage: settings.showTokenUsage,
    reducedMotion: settings.reducedMotion,
  };
}

/** Settings are created lazily so an account made before a field existed still works. */
export async function getSettings(userId: string): Promise<SettingsDTO> {
  const settings = await prisma.userSettings.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
  return serialize(settings);
}

export interface UpdateSettingsInput {
  theme?: ThemePreference;
  defaultModelId?: string | null;
  systemPrompt?: string | null;
  temperature?: number | null;
  sendOnEnter?: boolean;
  showTokenUsage?: boolean;
  reducedMotion?: boolean;
}

export async function updateSettings(
  userId: string,
  input: UpdateSettingsInput,
): Promise<SettingsDTO> {
  // A stored default must be a model the server would actually accept.
  if (input.defaultModelId) {
    await resolveModel(input.defaultModelId).catch(() => {
      throw AppError.badRequest('That model cannot be set as your default.');
    });
  }

  const settings = await prisma.userSettings.upsert({
    where: { userId },
    create: { userId, ...input },
    update: input,
  });
  return serialize(settings);
}
