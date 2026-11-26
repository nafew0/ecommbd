import { isFeedKind } from '@ecommbd/shared';
import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { Allow, Permission } from '@vendure/core';
import type { Request, Response } from 'express';
import { FEED_RETRY_AFTER_S, FEEDS_ROUTE } from './constants';
import { FeedService } from './feed.service';

/**
 * The product feeds (phase 31): `GET <STOREFRONT_URL>/feeds/meta.xml` and `/feeds/google.xml`,
 * fetched by Meta and Google on their own schedule. Public by design (the platforms can't sign in);
 * a private feed needs `?token=`, and a wrong or missing token gets the same 404 as a wrong
 * address. Always the last good file, with `ETag` and `Last-Modified`; never cached by anything
 * shared, since the address may carry the token. The file holds catalogue data only.
 */
@Controller(FEEDS_ROUTE)
export class FeedController {
    constructor(private feeds: FeedService) {}

    @Get(':file')
    @Allow(Permission.Public)
    async feed(
        @Param('file') file: string,
        @Query('token') token: unknown,
        @Req() req: Request,
        @Res() res: Response,
    ) {
        const kind = /^([a-z]+)\.xml$/.exec(file)?.[1];
        const found = isFeedKind(kind)
            ? await this.feeds.serve(kind, typeof token === 'string' ? token.slice(0, 200) : undefined)
            : ({ found: false, reason: 'off' } as const);
        res.setHeader('Cache-Control', 'private, no-cache');
        res.setHeader('X-Robots-Tag', 'noindex');
        if (!found.found) {
            if (found.reason === 'notBuilt') {
                // Being built for the first time: the platform should come back.
                res.setHeader('Retry-After', String(FEED_RETRY_AFTER_S));
                res.status(503).type('text/plain').send('The feed is being built. Try again in a minute.');
                return;
            }
            res.status(404).type('text/plain').send('Not found');
            return;
        }
        res.setHeader('ETag', found.etag);
        res.setHeader('Last-Modified', found.modified.toUTCString());
        const since = Date.parse(String(req.headers['if-modified-since'] ?? ''));
        const noneMatch = req.headers['if-none-match'];
        const unchanged = noneMatch
            ? String(noneMatch)
                  .split(',')
                  .some(tag => tag.trim().replace(/^W\//, '') === found.etag)
            : !Number.isNaN(since) && Math.floor(found.modified.getTime() / 1000) * 1000 <= since;
        if (unchanged) {
            await found.handle.close();
            res.status(304).end();
            return;
        }
        res.status(200);
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Content-Length', String(found.size));
        // The file was opened once: a rebuild that replaces it meanwhile doesn't touch this copy.
        found.handle
            .createReadStream()
            .on('error', () => res.destroy())
            .pipe(res);
    }
}
