import { generate } from 'lean-qr';
import { useMemo } from 'react';

/**
 * A QR code drawn as an inline SVG (one path, no styles, no image), so the admin's strict Content
 * Security Policy allows it. Black on white with the quiet zone the standard asks for, whatever
 * the page's colours: phone cameras need the contrast.
 */
export function QrCode({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
    const { path, modules } = useMemo(() => {
        const code = generate(value);
        const parts: string[] = [];
        for (let y = 0; y < code.size; y++) {
            for (let x = 0; x < code.size; x++) {
                if (code.get(x, y)) parts.push(`M${x + 4} ${y + 4}h1v1h-1z`);
            }
        }
        return { path: parts.join(''), modules: code.size + 8 };
    }, [value]);
    return (
        <svg
            role="img"
            aria-label={label}
            width={size}
            height={size}
            viewBox={`0 0 ${modules} ${modules}`}
            shapeRendering="crispEdges"
            className="rounded-md border border-line"
        >
            <rect width={modules} height={modules} fill="white" />
            <path d={path} fill="black" />
        </svg>
    );
}
