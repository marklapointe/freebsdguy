import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Plus, Pin } from 'lucide-react';
import { MdPreview } from 'md-editor-rt';
import { getMdEditorTheme, getPublicConfig } from '../lib/api';
import { onThemeChanged } from '../lib/theme-events';
import { usePostSearch } from '../lib/use-post-search';

export const Home = () => {
    const [limit, setLimit] = useState(10);
    const [searchPlacement, setSearchPlacement] = useState<string>('top');
    const [editorTheme, setEditorTheme] = useState<'light' | 'dark'>(getMdEditorTheme());
    const [searchDisabled, setSearchDisabled] = useState(false);
    const [ready, setReady] = useState(false);
    const { posts, search, setSearch, term, loadError, canLoadMore, noMatches, status, fetchPosts, loadMore, retry } =
        usePostSearch(ready, limit);

    useEffect(() => {
        return onThemeChanged(() => setEditorTheme(getMdEditorTheme()));
    }, []);

    useEffect(() => {
        getPublicConfig()
            .then(data => {
                const pageSize = Number(data.pagination) || 10;
                setLimit(pageSize);
                setSearchDisabled(!!data.security?.disablePublicSearch);
                const place = data.searchPlacement || 'top';
                // left/right → top for now (full sidebar layout later)
                setSearchPlacement(
                    place === 'none' || place === 'bottom' ? place : 'top'
                );
                return pageSize;
            })
            .catch(() => 10)
            .then(pageSize => {
                setReady(true);
                fetchPosts(0, pageSize);
            });
    }, []);

    const searchBox =
        searchPlacement !== 'none' && !searchDisabled ? (
            <div className="mb-8 relative" data-testid="public-search">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 opacity-50" size={20} />
                <input
                    id="search-input"
                    type="text"
                    placeholder="Search posts..."
                    className="w-full p-3 pl-10 rounded-lg bg-secondary border border-accent border-opacity-30 text-text focus:outline-none focus:ring-2 focus:ring-accent"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    autoComplete="off"
                />
            </div>
        ) : null;

    if (!ready) {
        return <div className="content-col mx-auto w-full max-w-3xl px-4 py-4 opacity-50">Loading…</div>;
    }

    return (
        <div className="content-col mx-auto w-full max-w-3xl px-4 py-4">
            <header className="page-intro">
                <p className="page-kicker">Journal</p>
                <h1 className="page-heading">Latest writing</h1>
            </header>
            {searchPlacement !== 'bottom' && searchBox}
            <p role="status" aria-live="polite" className="sr-only">{status}</p>
            {loadError && (
                <div role="alert" className="mb-6 p-4 border border-accent rounded text-center">
                    <p>{loadError}</p>
                    <button type="button" onClick={retry} className="mt-2 text-accent font-bold hover:underline">Try again</button>
                </div>
            )}
            <div className="grid gap-6">
                {posts.map(post => (
                    <article
                        key={post.slug}
                        className="post-card p-4 sm:p-6 bg-secondary rounded-lg shadow-lg hover:shadow-xl transition border-l-4 border-accent"
                    >
                        <p className="card-date">
                            {(() => {
                                const d = post.date ? new Date(post.date) : null;
                                return d && !Number.isNaN(d.getTime()) ? (
                                    <time dateTime={d.toISOString()}>{d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</time>
                                ) : null;
                            })()}
                        </p>
                        <h2 className="card-title text-2xl font-bold mb-2 flex items-center gap-2">
                            {post.pinned && (
                                <span title="Pinned Post">
                                    <Pin size={18} className="text-accent fill-accent" />
                                </span>
                            )}
                            <Link to={`/post/${post.slug}`} className="hover:text-accent">
                                {post.title}
                            </Link>
                        </h2>
                        <div className="post-summary mb-4 prose-sm max-w-none">
                            <MdPreview modelValue={post.summary || ''} theme={editorTheme} language="en-US" />
                        </div>
                        <Link to={`/post/${post.slug}`} className="card-more text-accent font-semibold hover:underline" aria-label={`Read more: ${post.title}`}>
                            Read more →
                        </Link>
                    </article>
                ))}
            </div>
            {canLoadMore && (
                <div className="mt-8 text-center">
                    <button
                        onClick={loadMore}
                        className="bg-accent text-on-accent p-3 px-10 rounded-full font-bold hover:bg-opacity-80 transition shadow-lg flex items-center gap-2 group mx-auto"
                    >
                        <Plus size={20} className="group-hover:rotate-90 transition-transform" /> Load More
                    </button>
                </div>
            )}
            {noMatches && (
                <div className="text-center py-20 opacity-50">
                    <p className="text-xl">No posts matching &quot;{term}&quot;</p>
                </div>
            )}
            {searchPlacement === 'bottom' && searchBox}
        </div>
    );
};
