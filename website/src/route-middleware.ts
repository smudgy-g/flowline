import { defineRouteMiddleware } from '@astrojs/starlight/route-data'
import type { StarlightRouteData } from '@astrojs/starlight/route-data'

type SidebarEntry = StarlightRouteData['sidebar'][number]

function sidebarHrefs(entries: SidebarEntry[]): Set<string> {
  const hrefs = new Set<string>()
  for (const entry of entries) {
    if (entry.type === 'link') hrefs.add(entry.href)
    else for (const href of sidebarHrefs(entry.entries)) hrefs.add(href)
  }
  return hrefs
}

export const onRequest = defineRouteMiddleware((context) => {
  const { pagination, sidebar } = context.locals.starlightRoute
  const hrefs = sidebarHrefs(sidebar)
  if (pagination.prev && !hrefs.has(pagination.prev.href)) pagination.prev = undefined
  if (pagination.next && !hrefs.has(pagination.next.href)) pagination.next = undefined
})
