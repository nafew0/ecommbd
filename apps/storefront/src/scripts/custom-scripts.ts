/**
 * Adds the merchant's custom scripts (roadmap phase 26) once the page is idle or first touched,
 * never before: they can't delay the first paint or the first tap. Loaded only by pages that carry
 * any. Each script is added on its own inside a try, so a broken one can't stop the others or the
 * page; an error inside a script is the browser's to report, and nothing of ours depends on it.
 */

interface LoaderScript {
    p: 'h' | 'f';
    a: Record<string, string>;
    b: string;
}

export function runCustomScripts() {
    let list: LoaderScript[] = [];
    try {
        list = JSON.parse(document.body.dataset.customScripts ?? '[]') as LoaderScript[];
    } catch {
        return;
    }
    let done = false;
    const run = () => {
        if (done) return;
        done = true;
        for (const item of list) {
            try {
                const script = document.createElement('script');
                for (const name in item.a) script.setAttribute(name, item.a[name]!);
                // Added scripts are async by default; keep the order the merchant wrote unless they asked.
                if (item.a.src && !('async' in item.a) && !('defer' in item.a)) script.async = false;
                if (item.b) script.textContent = item.b;
                (item.p === 'h' ? document.head : document.body).appendChild(script);
            } catch {
                /* one bad entry: the rest still load */
            }
        }
    };
    for (const type of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
        addEventListener(type, run, { once: true, passive: true });
    }
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 });
    else setTimeout(run, 3000);
}
