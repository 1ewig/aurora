/**
 * Aurora — src/components/ui/SectionLink.tsx
 *
 * Link wrapper that smooth-scrolls to same-page section anchors instead of
 * relying on Next.js hash navigation (which fails while LazySection sections
 * are still unmounted). Cross-page and path-only links behave like Link.
 */

"use client";

import Link from "next/link";
import { type ComponentProps, type MouseEvent } from "react";
import { scrollToSection } from "@/utils/scrollToSection";

interface SectionLinkProps extends ComponentProps<typeof Link> {}

export function SectionLink({ href, onClick, ...props }: SectionLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;

    const hrefString = typeof href === "string" ? href : (href.pathname ?? "");
    const [path, hash] = hrefString.split("#");
    if (!hash) return;

    /*
     * Read the pathname from `window` inside the handler instead of calling
     * usePathname(). URL hooks are URL data, and reading them during render
     * ties the route shell to a single URL (Next.js flags this as a
     * non-instant navigation); the handler is the only place we need it.
     */
    const currentPath = window.location.pathname;
    const targetPath = path || "/";
    if (currentPath === targetPath) {
      event.preventDefault();
      scrollToSection(hash);
    }
  };

  return <Link href={href} onClick={handleClick} {...props} />;
}
