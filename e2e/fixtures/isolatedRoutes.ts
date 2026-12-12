import type { BrowserContext, Page } from '@playwright/test';

export function blockExternalRequests(target: BrowserContext | Page, baseURL: string | undefined) {
    return target.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
}
