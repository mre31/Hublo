import React, { useEffect, useState } from 'react';
import { Download, Edit3, Music2, Save } from 'lucide-react';
import { api, fetchFileText, getFileRawUrl, triggerFileDownload } from '../../api/client';
import { FileEntry } from '../../api/types';
import { FileTypeGlyph } from '../../components/icons/FileIcons';
import { DialogFrame } from '../../components/ui/WindowFrame';
import { useToast } from '../../components/ui/toastContext';
import { useI18n } from '../../i18n';
import {
  formatBytes,
  formatDate,
  isPreviewableAudio,
  isPreviewableImage,
  isPreviewablePdf,
  isPreviewableText,
  isPreviewableVideo,
} from '../../lib/format';

export const FilePreviewDialog: React.FC<{
  entry: FileEntry;
  onClose: () => void;
  onSaved?: () => void;
}> = ({ entry, onClose, onSaved }) => {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();

  const isImg = isPreviewableImage(entry.name, entry.mime);
  const isVid = isPreviewableVideo(entry.name, entry.mime);
  const isAud = isPreviewableAudio(entry.name, entry.mime);
  const isPdf = isPreviewablePdf(entry.name, entry.mime);
  const isTxt = isPreviewableText(entry.name, entry.mime);

  const [textContent, setTextContent] = useState<string>('');
  // Saving is only offered once the whole file was read, otherwise it would overwrite it.
  const [textState, setTextState] = useState<'loading' | 'ready' | 'readonly' | 'error'>('loading');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [crlf, setCrlf] = useState(false);

  useEffect(() => {
    if (!isTxt) return;
    let active = true;
    setTextState('loading');
    setEditing(false);
    fetchFileText(entry.path)
      .then(({ text, editable }) => {
        if (!active) return;
        setTextContent(text);
        setCrlf(/\r\n/.test(text) && !/(^|[^\r])\n/.test(text));
        setTextState(editable ? 'ready' : 'readonly');
      })
      .catch(() => {
        if (active) setTextState('error');
      });
    return () => {
      active = false;
    };
  }, [entry.path, isTxt]);

  const handleSave = async () => {
    setSaving(true);
    try {
      // A textarea turns CRLF into LF while editing.
      const content = crlf ? textContent.replace(/\r?\n/g, '\r\n') : textContent;
      await api.fileSaveContent(entry.path, content);
      setEditing(false);
      pushToast({ kind: 'success', title: t('files.previewSaved'), subtitle: entry.name });
      onSaved?.();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setSaving(false);
    }
  };

  const rawUrl = getFileRawUrl(entry.path, false);

  return (
    <DialogFrame onClose={onClose} maxWidthClass="max-w-[920px]" zIndexClass="z-[60]" ariaLabel={entry.name}>
      {/* Header */}
      <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[var(--border)]">
        <div className="min-w-0">
          <h3 className="text-[1rem] font-semibold text-white truncate">{entry.name}</h3>
          <p className="text-[0.78125rem] text-[var(--text-2)] tabular-nums">
            {formatBytes(entry.size)} · {formatDate(entry.modified, lang)}
            {isTxt && textState === 'readonly' && ` · ${t('files.previewReadOnly')}`}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isTxt && textState === 'ready' && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer transition-colors"
            >
              <Edit3 className="h-3.5 w-3.5" />
              {t('files.previewEdit')}
            </button>
          )}
          {isTxt && editing && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? t('common.saving') : t('common.save')}
            </button>
          )}
          <button
            type="button"
            onClick={() => triggerFileDownload(entry.path, entry.name)}
            className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            {t('common.download')}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto p-5 flex items-center justify-center min-h-[340px] max-h-[68dvh] bg-black/30">
        {isImg && rawUrl !== '#' ? (
          <img
            src={rawUrl}
            alt={entry.name}
            className="max-w-full max-h-[62dvh] rounded-2xl object-contain shadow-2xl"
          />
        ) : isVid && rawUrl !== '#' && !rawUrl.startsWith('data:image/') ? (
          <video
            src={rawUrl}
            controls
            autoPlay
            className="max-w-full max-h-[62dvh] rounded-2xl bg-black shadow-2xl"
          />
        ) : isVid && rawUrl.startsWith('data:image/') ? (
          <div className="flex flex-col items-center gap-4 text-center">
            <img src={rawUrl} alt={entry.name} className="max-h-[42dvh] rounded-2xl shadow-2xl" />
            <p className="text-[0.8125rem] text-[var(--text-2)]">{entry.name}</p>
          </div>
        ) : isAud ? (
          <div className="flex flex-col items-center gap-5 w-full max-w-md py-6">
            <div className="flex h-24 w-24 items-center justify-center rounded-3xl bg-gradient-to-br from-pink-500/80 to-purple-600/80 shadow-xl border border-white/20">
              <Music2 className="h-11 w-11 text-white" />
            </div>
            <div className="text-center">
              <div className="text-[1.0625rem] font-semibold text-white">{entry.name}</div>
              <div className="text-[0.8125rem] text-[var(--text-2)]">{formatBytes(entry.size)}</div>
            </div>
            {rawUrl !== '#' && <audio src={rawUrl} controls className="w-full" />}
          </div>
        ) : isPdf && rawUrl !== '#' ? (
          <iframe
            src={rawUrl}
            title={entry.name}
            className="w-full h-[62dvh] rounded-xl bg-white"
          />
        ) : isTxt ? (
          textState === 'loading' || textState === 'error' ? (
            <div className="text-[0.875rem] text-[var(--text-2)]">
              {t(textState === 'loading' ? 'common.loading' : 'files.previewReadFailed')}
            </div>
          ) : editing ? (
            <textarea
              value={textContent}
              onChange={(e) => setTextContent(e.target.value)}
              spellCheck={false}
              className="w-full h-[58dvh] rounded-2xl bg-black/50 border border-[var(--border-strong)] p-4 text-[0.84375rem] leading-relaxed text-white/95 outline-none focus:border-[var(--accent)] resize-none"
              style={{ fontFamily: 'var(--font-mono)' }}
            />
          ) : (
            <pre
              className="w-full h-[58dvh] overflow-auto rounded-2xl bg-black/45 border border-[var(--border)] p-4 text-[0.84375rem] leading-relaxed text-white/90 whitespace-pre-wrap break-words"
              style={{ fontFamily: 'var(--font-mono)' }}
            >
              {textContent}
            </pre>
          )
        ) : (
          <div className="flex flex-col items-center text-center py-8">
            <FileTypeGlyph filename={entry.name} mime={entry.mime} size={76} />
            <p className="mt-4 text-[0.9375rem] text-[var(--text-2)]">{t('files.previewUnsupported')}</p>
            <button
              type="button"
              onClick={() => triggerFileDownload(entry.path, entry.name)}
              className="mt-5 flex items-center gap-2 rounded-full bg-[var(--accent)] hover:brightness-110 px-5 py-2.5 text-[0.875rem] font-medium text-white cursor-pointer"
            >
              <Download className="h-4 w-4" />
              {t('common.download')}
            </button>
          </div>
        )}
      </div>
    </DialogFrame>
  );
};
