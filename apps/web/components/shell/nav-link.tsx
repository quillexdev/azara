"use client";

import type { Route } from "next";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Link } from "@/components/ui/link.tsx";

/** A link of the main navigation. The one of the open page is underlined with the colour of a leaf. */
export function NavLink({ href, children }: { href: Route; children: ReactNode }) {
  const pathname = usePathname();
  const isHere = pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      aria-current={isHere ? "page" : undefined}
      className="flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent font-medium text-muted transition-colors hover:text-ink aria-[current=page]:border-leaf aria-[current=page]:text-ink"
      href={href}
    >
      {children}
    </Link>
  );
}
