class Provider {
    constructor() {
        this.base = "https://www.webtoons.com"
        this.mobile = "https://m.webtoons.com"
    }

    getSettings() {
        return { supportsMultiLanguage: false, supportsMultiScanlator: false }
    }

    async _request(base, path, accept = "text/html") {
        const response = await fetch(base + path, {
            headers: { Accept: accept, Referer: base + "/" },
            timeout: 15,
        })
        if (!response.ok) throw new Error(`WEBTOON request failed (HTTP ${response.status})`)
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

        const response = await this._request(this.base, "/en/search?keyword=" + encodeURIComponent(query))
        const html = await response.text()
        const results = new Map()
        for (const [, tag, card] of html.matchAll(/(<a\b[^>]*\bclass="[^"]*\b_card_item\b[^"]*"[^>]*>)([\s\S]*?)<\/a>/gi)) {
            const catalog = this._attr(tag, "data-webtoon-type")
            const type = { WEBTOON: "webtoon", CHALLENGE: "canvas" }[catalog]
            const number = this._attr(tag, "data-title-no")
            const heading = card.match(/<strong\s+class="title"[^>]*>([\s\S]*?)<\/strong>/i)?.[1]
            if (!type || !/^\d+$/.test(number) || !heading) continue
            const title = this._decode(heading.replace(/<[^>]*>/g, "")).trim()
            if (!title) continue
            const src = this._attr(card.match(/<img\b[^>]*>/i)?.[0] || "", "src")
            const image = /^https:\/\//i.test(src) ? src : ""
            const id = `${type}:${number}`
            results.set(id, { id, title, image, synonyms: [] })
        }
        if (!results.size && !html.includes("No results found for")) {
            throw new Error("WEBTOON search returned an unrecognized page")
        }
        return Array.from(results.values())
    }

    _chapterPath(id) {
        return typeof id === "string" && id.match(/^\/en\/(?:[a-z0-9%-]+\/){3}viewer\?title_no=(\d+)&episode_no=(\d+)(?:&readingLanguageCode=en)?$/i)
    }

    async findChapters(mangaId) {
        const match = typeof mangaId === "string" && mangaId.match(/^(webtoon|canvas):(\d+)$/)
        if (!match) throw new Error("WEBTOON received an invalid series ID")
        const [, type, number] = match
        const chapters = new Map()
        let cursor = 0
        do {
            const path = `/api/v1/${type}/${number}/episodes?pageSize=1000&cursor=${cursor}`
            const response = await this._request(this.mobile, path, "application/json")
            const data = await response.json()
            const result = data?.result
            if (!data?.success || !Array.isArray(result?.episodeList) || !Number.isInteger(result.nextCursor)) {
                throw new Error("WEBTOON returned an invalid episode list")
            }
            for (const episode of result.episodeList) {
                const id = episode?.viewerLink
                const viewer = this._chapterPath(id)
                if (!viewer || viewer[1] !== number || Number(viewer[2]) !== episode.episodeNo) continue
                const chapter = String(episode.episodeNo)
                const title = episode.episodeTitle || `Episode ${chapter}`
                chapters.set(id, { id, url: this.base + id, title, chapter })
            }
            const next = result.nextCursor
            if (next !== 0 && next <= cursor) throw new Error("WEBTOON episode pagination made no progress")
            cursor = next
        } while (cursor !== 0)

        return Array.from(chapters.values())
            .sort((a, b) => Number(a.chapter) - Number(b.chapter))
            .map((chapter, index) => ({ ...chapter, index }))
    }

    async findChapterPages(id) {
        if (!this._chapterPath(id)) throw new Error("WEBTOON received an invalid episode ID")
        const response = await this._request(this.base, id)
        const html = await response.text()
        const pages = []
        for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
            if (!this._attr(tag, "class").split(/\s+/).includes("_images")) continue
            const url = this._attr(tag, "data-url")
            if (/^https:\/\//i.test(url)) pages.push({ url, index: pages.length, headers: { Referer: this.base + "/" } })
        }
        if (!pages.length) throw new Error("WEBTOON reader returned no publicly readable images")
        return pages
    }
}
