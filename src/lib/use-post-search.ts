import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Post } from '../types';

/** What a failed list request tells the reader. */
function loadErrorMessage(err: unknown): string {
    const status = (err as { response?: { status?: number } })?.response?.status;
    return status === 403 ? 'Search is turned off on this site.' : 'Could not load posts. Try again.';
}

/** The line a screen reader hears about the search: searching, how many matched, or none. */
function statusText(term: string, loadedTerm: string, total: number, failed: boolean): string {
    if (term !== loadedTerm) return `Searching for ${term || 'all posts'}`;
    if (!term || failed) return '';
    if (total === 0) return `No posts match ${term}`;
    return `${total} ${total === 1 ? 'post matches' : 'posts match'} ${term}`;
}

/**
 * The home page list and its search. The server filters and pages, so a post
 * on any page can be found. Typing waits for a pause before it asks; an answer
 * to an older question never replaces a newer one; Load More keeps the term.
 */
export function usePostSearch(ready: boolean, limit: number) {
    const [posts, setPosts] = useState<Post[]>([]);
    const [search, setSearch] = useState('');
    // The search the server was last asked, once typing paused.
    const [term, setTerm] = useState('');
    // The search the posts on screen answer.
    const [loadedTerm, setLoadedTerm] = useState('');
    const [offset, setOffset] = useState(0);
    const [total, setTotal] = useState(0);
    const [loadError, setLoadError] = useState<string | null>(null);
    const latestRequest = useRef(0);

    const fetchPosts = (newOffset: number, pageSize = limit) => {
        const asked = term;
        const request = ++latestRequest.current;
        const q = asked ? `q=${encodeURIComponent(asked)}&` : '';
        setLoadError(null);
        api.get(`/posts?${q}limit=${pageSize}&offset=${newOffset}`)
            .then(res => {
                // An answer to an older search must not replace the newer one.
                if (request !== latestRequest.current) return;
                const list = res.data.posts || (Array.isArray(res.data) ? res.data : []);
                setPosts(prev => (newOffset === 0 ? list : [...prev, ...list]));
                setTotal(res.data.total ?? list.length);
                setOffset(newOffset);
                setLoadedTerm(asked);
            })
            .catch(err => {
                if (request !== latestRequest.current) return;
                // The posts on screen belong to another term: do not show them as this one's answer.
                if (newOffset === 0) {
                    setPosts([]);
                    setTotal(0);
                    setLoadedTerm(asked);
                }
                setLoadError(loadErrorMessage(err));
            });
    };

    useEffect(() => {
        const timer = setTimeout(() => setTerm(search.trim()), 250);
        return () => clearTimeout(timer);
    }, [search]);

    // A new search term starts again from the first page of its matches.
    useEffect(() => {
        if (ready) fetchPosts(0);
    }, [term]);

    // More pages belong to the term whose first page is on screen, never to one still loading.
    const canLoadMore = loadedTerm === term && posts.length < total;
    const noMatches = !!term && loadedTerm === term && posts.length === 0 && !loadError;
    const status = statusText(term, loadedTerm, total, !!loadError);

    return {
        posts, search, setSearch, term, loadError, canLoadMore, noMatches, status,
        fetchPosts, loadMore: () => fetchPosts(offset + limit), retry: () => fetchPosts(0)
    };
}
