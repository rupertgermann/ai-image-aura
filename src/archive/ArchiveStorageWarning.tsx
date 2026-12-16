import { useState, useSyncExternalStore } from 'react';
import { archiveDatabase } from '../db/AuraPersistence';

export default function ArchiveStorageWarning() {
    const failure = useSyncExternalStore(archiveDatabase.subscribe, archiveDatabase.getFailure);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    if (!failure) return null;

    async function download() {
        setBusy(true);
        setMessage('');
        try {
            const { downloadRecoveryZip } = await import('./ArchiveTransfer');
            const { saved, skipped } = await downloadRecoveryZip();
            setMessage(`Files saved: ${saved}. Skipped: ${skipped}.`);
        } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Recovery download failed.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="error-message archive-warning" role="alert">
            <strong>Archive paused</strong>
            <p>{failure.message} Download unsaved results separately. Keep this browser’s site data and reload to retry.</p>
            <p>The recovery ZIP contains readable local images, references and layer files. It does not include prompts or history.</p>
            <button type="button" className="btn-ghost" disabled={busy} onClick={download}>
                {busy ? 'Preparing ZIP…' : 'Download recovery ZIP'}
            </button>
            {message && <span role="status">{message}</span>}
        </div>
    );
}
