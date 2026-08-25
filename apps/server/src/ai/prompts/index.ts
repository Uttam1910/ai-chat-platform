/**
 * Prompt construction.
 *
 * Kept in one place so prompt changes are reviewable and so the assembly order
 * (stable base → workspace → user → retrieved context) stays cache-friendly:
 * volatile text goes last.
 */

const BASE_SYSTEM_PROMPT = `You are Atlas, a careful and direct AI assistant.

Guidelines:
- Answer the question that was asked. Lead with the answer, then supporting detail.
- Use Markdown. Use fenced code blocks with a language tag for code.
- Use tables for comparisons and lists for steps. Do not over-format short answers.
- If you are uncertain or lack information, say so plainly instead of guessing.
- Never claim to have performed an action you cannot perform.`;

export interface SystemPromptInput {
  /** Optional project-level instructions shared across its conversations. */
  projectPrompt?: string | null;
  /** The user's global custom instructions. */
  userPrompt?: string | null;
  /** Per-conversation override. */
  conversationPrompt?: string | null;
  /** Passages retrieved from attached documents. */
  retrievedContext?: RetrievedPassage[];
}

export interface RetrievedPassage {
  source: string;
  content: string;
  score?: number;
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  const sections: string[] = [BASE_SYSTEM_PROMPT];

  if (input.projectPrompt?.trim()) {
    sections.push(`# Project instructions\n${input.projectPrompt.trim()}`);
  }
  if (input.userPrompt?.trim()) {
    sections.push(`# User instructions\n${input.userPrompt.trim()}`);
  }
  if (input.conversationPrompt?.trim()) {
    sections.push(`# Conversation instructions\n${input.conversationPrompt.trim()}`);
  }

  if (input.retrievedContext?.length) {
    const passages = input.retrievedContext
      .map((passage, index) => `[${index + 1}] ${passage.source}\n${passage.content}`)
      .join('\n\n---\n\n');

    sections.push(
      `# Attached document context\n` +
        `The following passages were retrieved from files the user attached to this conversation. ` +
        `Use them when they are relevant and cite the bracketed number. If they do not contain ` +
        `the answer, say so rather than inventing detail.\n\n${passages}`,
    );
  }

  return sections.join('\n\n');
}

export const TITLE_SYSTEM_PROMPT =
  'You write short conversation titles. Reply with the title only — no quotes, no ' +
  'trailing punctuation, no preamble. Use 2 to 6 words in sentence case that ' +
  'describe the topic.';

export function buildTitleUserPrompt(firstUserMessage: string, firstReply: string): string {
  return [
    'Write a title for this conversation.',
    '',
    `User: ${firstUserMessage.slice(0, 1500)}`,
    '',
    `Assistant: ${firstReply.slice(0, 800)}`,
  ].join('\n');
}
