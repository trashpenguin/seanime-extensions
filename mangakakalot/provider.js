class Provider {
    constructor() {
        this.base = "https://www.mangagoku.com"
    }

    getSettings() {
        return { supportsMultiLanguage: false, supportsMultiScanlator: false }
    }

    async _request(path, accept = "text/html") {
        const response = await fetch(this.base + path, {
            headers: { Accept: accept, Referer: this.base + "/" },
            timeout: 15,
        })
        if (!response.ok) throw new Error(`MangaKakalot request failed (HTTP ${response.status})`)
        return response
    }

    _decode(text) {
        const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " }
        return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, value) => {
            if (value[0] !== "#") return entities[value.toLowerCase()]
            const number = value[1].toLowerCase() === "x" ? parseInt(value.slice(2), 16) : Number(value.slice(1))
            return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity
        })
    }

    _attr(tag, name) {
        const match = tag.match(new RegExp("\\s" + name + '="([^"]*)"', "i"))
        return match ? this._decode(match[1]).trim() : ""
    }

    async search(opts) {
        const query = typeof opts?.query === "string" ? opts.query.trim() : ""
        if (!query) return []

        const response = await this._request("/search?q=" + encodeURIComponent(query))
        const html = await response.text()
        const covers = new Map()
        for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
            const src = this._attr(tag, "src")
            if (/^https:\/\//i.test(src)) covers.set(this._attr(tag, "alt"), src)
        }

        const results = new Map()
        for (const [, tag] of html.matchAll(/<h3\b[^>]*>\s*(<a\b[^>]*>)/gi)) {
            const id = this._attr(tag, "href").match(/^\/manga\/([a-z0-9-]+)$/i)?.[1]
            const title = this._attr(tag, "title")
            if (id && title) results.set(id, { id, title, image: covers.get(title) || "", synonyms: [] })
        }
        if (!results.size && !html.includes("No manga matches this search.")) {
            throw new Error("MangaKakalot search returned an unrecognized page")
        }
        return Array.from(results.values())
    }

    async findChapters(mangaId) {
        if (typeof mangaId !== "string" || !/^[a-z0-9-]+$/i.test(mangaId)) {
            throw new Error("MangaKakalot received an invalid manga ID")
        }
        const response = await this._request(`/api/manga/${mangaId}/chapters?limit=-1`, "application/json")
        const data = await response.json()
        if (!data?.success || !Array.isArray(data.data?.chapters)) {
            throw new Error("MangaKakalot returned an invalid chapter list")
        }

        const chapters = new Map()
        for (const item of data.data.chapters) {
            if (!item || typeof item.chapter_slug !== "string" ||
                !/^[a-z0-9-]+$/i.test(item.chapter_slug) || !Number.isFinite(item.chapter_num)) continue
            const id = `/manga/${mangaId}/${item.chapter_slug}`
            const chapter = String(item.chapter_num)
            const title = typeof item.chapter_name === "string" ? this._decode(item.chapter_name).trim() : ""
            chapters.set(id, { id, url: this.base + id, title: title || `Chapter ${chapter}`, chapter })
        }
        if (data.data.chapters.length && !chapters.size) throw new Error("MangaKakalot returned no valid chapters")
        return Array.from(chapters.values())
            .sort((a, b) => Number(a.chapter) - Number(b.chapter))
            .map((chapter, index) => ({ ...chapter, index }))
    }

    async findChapterPages(id) {
        if (typeof id !== "string" || !/^\/manga\/[a-z0-9-]+\/[a-z0-9-]+$/i.test(id)) {
            throw new Error("MangaKakalot received an invalid chapter ID")
        }
        const response = await this._request(id)
        const html = await response.text()
        const pages = new Map()
        for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
            const number = this._attr(tag, "alt").match(/\bpage (\d+) - MangaGoku$/i)?.[1]
            const url = this._attr(tag, "src")
            if (number && /^https:\/\//i.test(url)) pages.set(Number(number), url)
        }
        if (!pages.size) throw new Error("MangaKakalot reader returned no page images")
        return Array.from(pages).sort(([a], [b]) => a - b)
            .map(([, url], index) => ({ url, index, headers: { Referer: this.base + "/" } }))
    }
}
