import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query';
import { errorMessage } from '@/lib/api';
import { toast } from '@/components/ui/toast-store';
import type { Attachment } from '@/types/api';
import { chatApi } from './chat.api';

/**
 * Composer attachments.
 *
 * Files upload immediately on selection rather than on send, so extraction has
 * already happened (or failed, visibly) by the time the message goes out. The
 * client checks size and type first purely to give a fast, specific error —
 * the server re-checks both, and sniffs the actual bytes.
 */

interface PendingUpload {
  id: string;
  filename: string;
  sizeBytes: number;
}

/** Account-only: a guest cannot upload, so it is not requested for them. */
export function useUploadCapabilities(enabled = true) {
  return useQuery({
    queryKey: queryKeys.uploadCapabilities,
    queryFn: chatApi.uploadCapabilities,
    enabled,
    staleTime: 60 * 60_000,
  });
}

export function useAttachments(conversationId?: string, enabled = true) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const { data: capabilities } = useUploadCapabilities(enabled);

  const accept = capabilities?.types.flatMap((type) => type.extensions).join(',') ?? '';

  const validate = useCallback(
    (files: File[]): { valid: File[]; rejected: string[] } => {
      const valid: File[] = [];
      const rejected: string[] = [];
      const maxBytes = capabilities?.maxBytes ?? 20 * 1024 * 1024;
      const allowedExtensions = new Set(
        capabilities?.types.flatMap((type) => type.extensions) ?? [],
      );

      for (const file of files) {
        const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
        if (file.size > maxBytes) {
          rejected.push(`${file.name} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
        } else if (allowedExtensions.size > 0 && !allowedExtensions.has(extension)) {
          rejected.push(`${file.name} is not a supported file type`);
        } else {
          valid.push(file);
        }
      }
      return { valid, rejected };
    },
    [capabilities],
  );

  const add = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      const limit = capabilities?.maxPerMessage ?? 6;
      if (attachments.length + files.length > limit) {
        toast.error('Too many files', `You can attach up to ${limit} files to one message.`);
        return;
      }

      const { valid, rejected } = validate(files);
      for (const reason of rejected) toast.error('File not attached', reason);
      if (valid.length === 0) return;

      const placeholders: PendingUpload[] = valid.map((file) => ({
        id: crypto.randomUUID(),
        filename: file.name,
        sizeBytes: file.size,
      }));
      setPending((current) => [...current, ...placeholders]);

      try {
        const uploaded = await chatApi.upload(valid, conversationId);
        setAttachments((current) => [...current, ...uploaded]);

        for (const file of uploaded) {
          if (file.status === 'FAILED') {
            toast.error(`Could not read ${file.filename}`, file.error ?? undefined);
          }
        }
      } catch (error) {
        toast.error('Upload failed', errorMessage(error));
      } finally {
        const ids = new Set(placeholders.map((item) => item.id));
        setPending((current) => current.filter((item) => !ids.has(item.id)));
      }
    },
    [attachments.length, capabilities, conversationId, validate],
  );

  const remove = useCallback((id: string) => {
    setAttachments((current) => current.filter((item) => item.id !== id));
    // The blob is deleted server-side too; an orphan would be invisible clutter.
    void chatApi.deleteFile(id).catch(() => undefined);
  }, []);

  const clear = useCallback(() => {
    setAttachments([]);
    setPending([]);
  }, []);

  return {
    attachments,
    pending,
    accept,
    capabilities,
    add,
    remove,
    clear,
    isUploading: pending.length > 0,
  };
}
