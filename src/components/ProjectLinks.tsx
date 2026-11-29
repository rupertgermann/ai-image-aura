import { Coffee, GitFork, Heart, Tag } from 'lucide-react';
import { version } from '../../package.json';

const repositoryUrl = 'https://github.com/rupertgermann/ai-image-aura';

export default function ProjectLinks({ className, versionOnly = false }: { className: string; versionOnly?: boolean }) {
    return (
        <nav className={className} aria-label="Project links">
            <a
                href={`${repositoryUrl}/releases/tag/v${version}`}
                aria-label={`Release v${version}`}
                title={`Release notes for v${version}`}
                target="_blank"
                rel="noopener noreferrer"
            >
                <Tag size={14} aria-hidden="true" /> v{version}
            </a>
            {!versionOnly && (
                <>
                    <a href={repositoryUrl} title="Open the AURA repository on GitHub" target="_blank" rel="noopener noreferrer">
                        <GitFork size={14} aria-hidden="true" /> GitHub
                    </a>
                    <a href="https://www.patreon.com/rupertgermann" title="Support AURA on Patreon" target="_blank" rel="noopener noreferrer">
                        <Heart size={14} aria-hidden="true" /> Patreon
                    </a>
                    <a href="https://buymeacoffee.com/rupertgermann" title="Support AURA on Buy Me a Coffee" target="_blank" rel="noopener noreferrer">
                        <Coffee size={14} aria-hidden="true" /> Buy Me a Coffee
                    </a>
                </>
            )}
        </nav>
    );
}
