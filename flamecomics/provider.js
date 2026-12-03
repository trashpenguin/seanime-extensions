class Provider {
    constructor() {
        this.base = "https://flamecomics.xyz"
        this.images = "https://cdn.flamecomics.xyz/uploads/images/series/"
    }

    getSettings() {
        return { supportsMultiLanguage: false, supportsMultiScanlator: false }
    }

    async _pageProps(path) {
        const response = await fetch(this.base + path, {
            headers: { Accept: "text/html", Referer: this.base + "/" },
            timeout: 15,
        })
        if (!response.ok) throw new Error(`Flame Comics request failed (HTTP ${response.status})`)
        const html = await response.text()
        const state = html.match(/<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/i)?.[1]
        if (!state) throw new Error("Flame Comics returned an unrecognized page")
        const props = JSON.parse(state)?.props?.pageProps
        if (!props) throw new Error("Flame Comics returned no page data")
        return props
    }

    _normalize(title) {
        return title.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    }

    async search(opts) {
        const query = typeof opts?.query === "string" ? this._normalize(opts.query) : ""
        if (!query) return []

        // The browse page sends its complete catalog for client-side filtering.
        const { series } = await this._pageProps("/browse")
        if (!Array.isArray(series)) throw new Error("Flame Comics returned an invalid catalog")
        const results = []
        for (const item of series) {
            if (!Number.isInteger(item?.series_id) || typeof item.title !== "string" ||
                item.language !== "English" || !["Manhwa", "Manhua", "Manga", "Comic"].includes(item.type)) continue
            const title = item.title.trim()
            if (!this._normalize(title).includes(query)) continue
            const id = String(item.series_id)
            const image = item.cover ? `${this.images}${id}/${encodeURIComponent(item.cover)}` : ""
            results.push({ id, title, image, synonyms: [] })
        }
        return results
    }

    async findChapters(mangaId) {
        if (typeof mangaId !== "string" || !/^\d+$/.test(mangaId)) {
            throw new Error("Flame Comics received an invalid series ID")
        }
        const { chapters } = await this._pageProps(`/series/${mangaId}`)
        if (!Array.isArray(chapters)) throw new Error("Flame Comics returned an invalid chapter list")

        const results = new Map()
        for (const item of chapters) {
            if (!item || item.series_id !== Number(mangaId) || item.notice || typeof item.token !== "string" ||
                !/^[a-z0-9]+$/i.test(item.token) || !/^\d+(?:\.\d+)?$/.test(String(item.chapter))) continue
            const id = `${mangaId}/${item.token}`
            const chapter = String(Number(item.chapter))
            const title = item.title ? `Chapter ${chapter}: ${item.title}` : `Chapter ${chapter}`
            results.set(id, { id, url: `${this.base}/series/${id}`, title, chapter })
        }
        return Array.from(results.values())
            .sort((a, b) => Number(a.chapter) - Number(b.chapter))
            .map((chapter, index) => ({ ...chapter, index }))
    }

    async findChapterPages(id) {
        const match = typeof id === "string" && id.match(/^(\d+)\/([a-z0-9]+)$/i)
        if (!match) throw new Error("Flame Comics received an invalid chapter ID")
        const [, seriesId, token] = match
        const { chapter } = await this._pageProps(`/series/${id}`)
        if (chapter?.series_id !== Number(seriesId) || chapter.token !== token ||
            chapter.draft || chapter.hidden || !chapter.images || typeof chapter.images !== "object") {
            throw new Error("Flame Comics reader returned no public image list")
        }
        const files = Object.entries(chapter.images).filter(([key, file]) =>
            /^\d+$/.test(key) && typeof file?.name === "string" && /\.(?:jpe?g|png|webp|avif|gif)$/i.test(file.name))
        if (!files.length) throw new Error("Flame Comics reader returned no page images")
        const version = Number.isInteger(chapter.unix_timestamp) ? `?${chapter.unix_timestamp}` : ""
        return files.sort(([a], [b]) => Number(a) - Number(b)).map(([, file], index) => ({
            url: `${this.images}${id}/${encodeURIComponent(file.name)}${version}`,
            index,
            headers: { Referer: this.base + "/" },
        }))
    }
}
