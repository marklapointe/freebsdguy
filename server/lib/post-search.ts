import type { PostMetadata } from './posts.ts';

/**
 * The posts whose slug, title, summary or author contains `query`, ignoring
 * case. The query is plain text. A blank query keeps every post.
 */
export const filterPosts = (posts: PostMetadata[], query: string): PostMetadata[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return posts;
    return posts.filter(post =>
        [post.slug, post.title, post.summary, post.author].some(
            field => typeof field === 'string' && field.toLowerCase().includes(needle)
        )
    );
};
