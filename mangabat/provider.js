class Provider {
    constructor() {
        this.base = "https://mangabats.co"
    }

    getSettings() {
        return { supportsMultiLanguage: false, supportsMultiScanlator: false }
    }

    async _fetchHTML(path, headers = {}) {
        const response = await fetch(this.base + path, {
            headers: { Accept: "text/html", Referer: this.base + "/", ...headers },
            timeout: 15,
        })
        if (!response.ok) throw new Error(`MangaBat request failed (HTTP ${response.status})`)
        return response.text()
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

        const html = await this._fetchHTML("/search?q=" + encodeURIComponent(query))
        const results = new Map()
        for (const [, link, cover] of html.matchAll(/(<a\b[^>]*>)\s*(<img\b[^>]*>)/gi)) {
            const id = this._attr(link, "href").match(/^\/manga\/([a-z0-9-]+)$/i)?.[1]
            const title = this._attr(link, "title")
            const src = this._attr(cover, "src")
            if (id && title) {
                const image = /^https:\/\//i.test(src) ? src : ""
                results.set(id, { id, title, image, synonyms: [] })
            }
        }
        if (!results.size && !html.includes("No titles found.")) {
            throw new Error("MangaBat search returned an unrecognized page")
        }
        return Array.from(results.values())
    }

    async findChapters(mangaId) {
        if (typeof mangaId !== "string" || !/^[a-z0-9-]+$/i.test(mangaId)) {
            throw new Error("MangaBat received an invalid manga ID")
        }
        const path = `/manga/${mangaId}`
        const html = await this._fetchHTML(path)
        const english = Array.from(html.matchAll(/(<ul\b[^>]*\bclass="[^"]*\bchapter-list-item\b[^"]*"[^>]*>)([\s\S]*?)<\/ul>/gi))
            .find(([, tag]) => this._attr(tag, "data-code").toUpperCase() === "EN")
        if (!english) {
            if (html.includes('id="chapter-list-body"')) return []
            throw new Error("MangaBat returned an unrecognized chapter list")
        }

        const chapters = new Map()
        let [, meta, batch] = english
        let offset = -1
        while (true) {
            for (const [, row, link, name] of batch.matchAll(/(<li\b[^>]*\bdata-number="[^"]+"[^>]*>)\s*(<a\b[^>]*>)([^<]*)<\/a>/gi)) {
                const id = this._attr(link, "href")
                const chapter = this._attr(row, "data-number")
                if (!id.startsWith(`/read/${mangaId}/en/`) || !/^\/read\/[a-z0-9-]+\/en\/[a-z0-9][a-z0-9.-]*$/i.test(id)) continue
                const title = this._decode(name).trim() || this._attr(link, "title")
                chapters.set(id, { id, url: this.base + id, title, chapter })
            }

            if (this._attr(meta, "data-has-more") !== "true") break
            const next = Number(this._attr(meta, offset < 0 ? "data-offset" : "data-next-offset"))
            if (!Number.isInteger(next) || next <= Math.max(offset, 0)) {
                throw new Error("MangaBat chapter pagination made no progress")
            }
            offset = next
            const volume = this._attr(meta, "data-trailing-volume")
            const previousVolume = volume ? "&previous_volume=" + encodeURIComponent(volume) : ""
            batch = await this._fetchHTML(
                `${path}/chapters?lang=EN&offset=${offset}${previousVolume}`,
                { "X-Requested-With": "XMLHttpRequest" },
            )
            meta = batch.match(/<span\b[^>]*\bclass="chapter-batch-meta"[^>]*>/i)?.[0]
            if (!meta) throw new Error("MangaBat returned an invalid chapter batch")
        }

        const total = Number(this._attr(meta, "data-total"))
        if (total && chapters.size < total) throw new Error("MangaBat returned an incomplete chapter list")
        return Array.from(chapters.values())
            .sort((a, b) => Number(a.chapter) - Number(b.chapter))
            .map((chapter, index) => ({ ...chapter, index }))
    }

    async findChapterPages(id) {
        if (typeof id !== "string" || !/^\/read\/[a-z0-9-]+\/en\/[a-z0-9][a-z0-9.-]*$/i.test(id)) {
            throw new Error("MangaBat received an invalid chapter ID")
        }
        const html = await this._fetchHTML(id)
        const pages = []
        for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
            if (!this._attr(tag, "class").split(/\s+/).includes("chapter-page-img")) continue
            const url = this._attr(tag, "src")
            if (/^https:\/\//i.test(url)) pages.push({ url, index: pages.length, headers: { Referer: this.base + "/" } })
        }
        if (!pages.length) throw new Error("MangaBat reader returned no page images")
        return pages
    }
}
