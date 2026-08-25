import { prisma } from '../../lib/prisma.js';
import { messageInclude, messageText, type MessageWithRelations } from '../messages/message.serializer.js';
import { requireConversation } from './conversation.service.js';

/** Conversation export. Ownership is re-checked here, not assumed from the route. */

export type ExportFormat = 'markdown' | 'json';

export interface ExportResult {
  filename: string;
  contentType: string;
  body: string;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'conversation'
  );
}

export async function exportConversation(
  userId: string,
  conversationId: string,
  format: ExportFormat,
): Promise<ExportResult> {
  const conversation = await requireConversation(userId, conversationId);

  const messages = (await prisma.message.findMany({
    where: { conversationId, status: { in: ['COMPLETE', 'ERROR', 'CANCELLED'] } },
    include: messageInclude,
    orderBy: { sequence: 'asc' },
  })) as MessageWithRelations[];

  const stamp = new Date().toISOString().slice(0, 10);
  const base = `${slugify(conversation.title)}-${stamp}`;

  if (format === 'json') {
    return {
      filename: `${base}.json`,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(
        {
          title: conversation.title,
          exportedAt: new Date().toISOString(),
          model: conversation.modelId,
          messages: messages.map((message) => ({
            role: message.role,
            model: message.modelId,
            createdAt: message.createdAt.toISOString(),
            content: messageText(message),
            attachments: message.attachments.map((file) => file.filename),
          })),
        },
        null,
        2,
      ),
    };
  }

  const lines: string[] = [
    `# ${conversation.title}`,
    '',
    `*Exported ${new Date().toLocaleString('en-GB')} · ${messages.length} messages*`,
    '',
  ];

  for (const message of messages) {
    const who =
      message.role === 'USER' ? 'You' : message.role === 'ASSISTANT' ? (message.modelId ?? 'Assistant') : 'System';
    lines.push(`---`, '', `### ${who}`, '');
    if (message.attachments.length > 0) {
      lines.push(`> Attachments: ${message.attachments.map((f) => f.filename).join(', ')}`, '');
    }
    lines.push(messageText(message) || '_(no content)_', '');
  }

  return {
    filename: `${base}.md`,
    contentType: 'text/markdown; charset=utf-8',
    body: lines.join('\n'),
  };
}
