/**
 * Home + PostModal remaining branches.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();

vi.mock('../src/lib/api', () => ({
    api: { get: (...a: unknown[]) => get(...a), post: vi.fn() },
    getPublicConfig: () => get('/config').then((r: any) => r.data),
    invalidatePublicConfig: () => {},
    getMdEditorTheme: () => 'dark',
    getEffectiveThemeMode: () => 'dark'
}));

vi.mock('md-editor-rt', () => ({
    MdEditor: ({ modelValue, onChange }: any) => (
        <textarea data-testid="md-editor" value={modelValue || ''} onChange={e => onChange?.(e.target.value)} />
    ),
    MdPreview: ({ modelValue }: any) => <div data-testid="md-preview">{modelValue}</div>
}));

import { Home } from '../src/components/Home';
import { PostModal } from '../src/components/PostModal';

describe('Home remaining', () => {
    beforeEach(() => {
        get.mockReset();
    });

    it('loads posts, search filter, load more, bottom search, theme event', async () => {
        get.mockImplementation((url: string) => {
            if (url === '/config')
                return Promise.resolve({ data: { pagination: 2, searchPlacement: 'bottom' } });
            if (url.startsWith('/posts') && url.includes('q=zzz'))
                return Promise.resolve({ data: { posts: [], total: 0 } });
            if (url.startsWith('/posts'))
                return Promise.resolve({
                    data: {
                        posts: [
                            { slug: 'a', title: 'Alpha', summary: 'first', date: '2026-01-01', pinned: true },
                            { slug: 'b', title: 'Beta', summary: 'second', date: '', pinned: false }
                        ],
                        total: 4
                    }
                });
            return Promise.resolve({ data: {} });
        });
        render(
            <MemoryRouter>
                <Home />
            </MemoryRouter>
        );
        await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
        expect(screen.getByTestId('public-search')).toBeTruthy();
        fireEvent.change(screen.getByPlaceholderText(/Search posts/i), { target: { value: 'zzz' } });
        await waitFor(() => expect(screen.getByText(/No posts matching/i)).toBeTruthy());
        fireEvent.change(screen.getByPlaceholderText(/Search posts/i), { target: { value: '' } });
        await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
        fireEvent.click(screen.getByText(/Load More/i));
        await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining('offset=2')));
        await act(async () => {
            window.dispatchEvent(new CustomEvent('themeChanged'));
        });
    });

    it('config failure still loads; none search placement; array posts shape', async () => {
        get.mockImplementation((url: string) => {
            if (url === '/config') return Promise.reject(new Error('x'));
            if (url.startsWith('/posts'))
                return Promise.resolve({
                    data: [{ slug: 'only', title: 'Only', summary: '', date: '2026-01-01' }]
                });
            return Promise.resolve({ data: {} });
        });
        render(
            <MemoryRouter>
                <Home />
            </MemoryRouter>
        );
        await waitFor(() => expect(screen.getByText('Only')).toBeTruthy());
    });

    it('searchPlacement none hides search', async () => {
        get.mockImplementation((url: string) => {
            if (url === '/config') return Promise.resolve({ data: { pagination: 10, searchPlacement: 'none' } });
            if (url.startsWith('/posts')) return Promise.resolve({ data: { posts: [], total: 0 } });
            return Promise.resolve({ data: {} });
        });
        render(
            <MemoryRouter>
                <Home />
            </MemoryRouter>
        );
        await waitFor(() => expect(screen.queryByTestId('public-search')).toBeNull());
    });
});

const ALL = Array.from({ length: 25 }, (_, i) => ({
    slug: `p${i}`,
    title: i === 21 ? 'IPv6 everywhere over WireGuard' : `Post number ${i}`,
    summary: i >= 20 ? 'late' : 'early',
    date: '2026-01-01'
}));

/** A server that filters on q, then pages. */
function server(url: string) {
    if (url === '/config') return Promise.resolve({ data: { pagination: 10, searchPlacement: 'top' } });
    const params = new URLSearchParams(url.split('?')[1]);
    const q = (params.get('q') || '').toLowerCase();
    const limit = Number(params.get('limit'));
    const offset = Number(params.get('offset'));
    const hits = ALL.filter(p => !q || p.title.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q));
    return Promise.resolve({ data: { posts: hits.slice(offset, offset + limit), total: hits.length } });
}

describe('Home search asks the server (Mark 2026-11-30: search did not work)', () => {
    beforeEach(() => {
        get.mockReset();
        get.mockImplementation(server);
    });

    it('finds a post that is not on the first page by asking the server', async () => {
        render(<MemoryRouter><Home /></MemoryRouter>);
        await waitFor(() => expect(screen.getByText('Post number 0')).toBeTruthy());
        expect(screen.queryByText(/WireGuard/)).toBeNull();
        fireEvent.change(screen.getByPlaceholderText(/Search posts/i), { target: { value: 'wireguard' } });
        await waitFor(() => expect(screen.getByText(/IPv6 everywhere over WireGuard/)).toBeTruthy());
        expect(screen.queryByText('Post number 0')).toBeNull();
        expect(get.mock.calls.some(c => String(c[0]).includes('q=wireguard'))).toBe(true);
    });

    it('says so when nothing matches, and shows the list again when cleared', async () => {
        render(<MemoryRouter><Home /></MemoryRouter>);
        await waitFor(() => expect(screen.getByText('Post number 0')).toBeTruthy());
        const box = screen.getByPlaceholderText(/Search posts/i);
        fireEvent.change(box, { target: { value: 'zzzz' } });
        await waitFor(() => expect(screen.getByText(/No posts matching/i)).toBeTruthy());
        fireEvent.change(box, { target: { value: '' } });
        await waitFor(() => expect(screen.getByText('Post number 0')).toBeTruthy());
        expect(screen.queryByText(/No posts matching/i)).toBeNull();
    });

    it('Load More keeps the search term and appends the next page of matches', async () => {
        render(<MemoryRouter><Home /></MemoryRouter>);
        await waitFor(() => expect(screen.getByText('Post number 0')).toBeTruthy());
        fireEvent.change(screen.getByPlaceholderText(/Search posts/i), { target: { value: 'e' } });
        await waitFor(() => expect(get.mock.calls.some(c => String(c[0]).startsWith('/posts?q=e&limit=10&offset=0'))).toBe(true));
        await waitFor(() => expect(screen.getByText(/Load More/i)).toBeTruthy());
        fireEvent.click(screen.getByText(/Load More/i));
        await waitFor(() =>
            expect(get.mock.calls.some(c => /q=e&/.test(String(c[0])) && String(c[0]).includes('offset=10'))).toBe(true)
        );
    });

    it('does not mix two searches: Load More waits for the new term, and a failed search shows an error, not the old list', async () => {
        let releaseBeta: (v: unknown) => void = () => {};
        get.mockImplementation((url: string) => {
            if (url.includes('q=beta') && url.includes('offset=0')) {
                return new Promise(resolve => { releaseBeta = resolve; });
            }
            if (url.includes('q=gamma')) return Promise.reject({ response: { status: 500 } });
            return server(url);
        });
        render(<MemoryRouter><Home /></MemoryRouter>);
        await waitFor(() => expect(screen.getByText('Post number 0')).toBeTruthy());
        const box = screen.getByPlaceholderText(/Search posts/i);
        fireEvent.change(box, { target: { value: 'beta' } });
        await waitFor(() => expect(get.mock.calls.some(c => String(c[0]).includes('q=beta'))).toBe(true));
        // beta's first page is still pending: no Load More that would page the old list
        expect(screen.queryByText(/Load More/i)).toBeNull();
        releaseBeta({ data: { posts: [{ slug: 'b1', title: 'Beta one', summary: '', date: '2026-01-01' }], total: 1 } });
        await waitFor(() => expect(screen.getByText('Beta one')).toBeTruthy());
        expect(screen.queryByText('Post number 0')).toBeNull();
        expect(screen.getByRole('status').textContent).toMatch(/1 post matches beta/);

        fireEvent.change(box, { target: { value: 'gamma' } });
        await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
        expect(screen.queryByText('Beta one')).toBeNull();
        expect(screen.getByRole('alert').textContent).toMatch(/Try again/);
    });
});

describe('PostModal remaining', () => {
    it('cancel, slug change, summary, enhance apply paths with ai off', () => {
        const onCancel = vi.fn();
        const setPost = vi.fn();
        render(
            <PostModal
                isOpen
                post={{ slug: 's', title: 'T', summary: 'sum', content: 'body', pinned: false }}
                onSave={e => e.preventDefault()}
                onCancel={onCancel}
                onAutoSummarize={() => {}}
                isSummarizing={false}
                onAutoEnhance={() => {}}
                isEnhancing={false}
                enhancedPreview={null}
                onApplyEnhancement={() => {}}
                onDismissEnhancement={() => {}}
                setPost={setPost}
                aiEnabled={false}
            />
        );
        fireEvent.change(screen.getByLabelText(/Slug/i), { target: { value: 'new-slug' } });
        fireEvent.change(screen.getByLabelText(/Summary/i), { target: { value: 's2' } });
        expect(setPost).toHaveBeenCalled();
        fireEvent.click(screen.getByText(/Cancel/i));
        expect(onCancel).toHaveBeenCalled();
    });
});
