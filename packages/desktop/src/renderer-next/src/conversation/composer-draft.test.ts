import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDraft,
  draftSaveFailed,
  flushDraft,
  flushDrafts,
  loadDraftImages,
  readDraft,
  saveDraftImages,
  settleAcceptedDraft,
  writeDraftCaret,
  writeDraftContent,
  writeDraftImages,
  writeDraftQuote,
  writeDraftQuotes,
  writeDraftText
} from './composer-draft'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, String(value))
    },
    removeItem: (key) => {
      values.delete(key)
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    }
  }
}

function imageFile(name = 'shot.png'): File {
  return new File([new Uint8Array([1, 2, 3])], name, {
    type: 'image/png',
    lastModified: 1_700_000_000_000
  })
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('composer drafts', () => {
  it('retains a failed draft in memory and retries it on page hide', () => {
    const storage = localStorage
    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    writeDraftText('full-storage', '不要丢掉')
    flushDraft('full-storage')
    expect(draftSaveFailed('full-storage')).toBe(true)
    expect(draftSaveFailed('other')).toBe(false)
    expect(readDraft('full-storage').text).toBe('不要丢掉')
    flushDrafts()
    expect(draftSaveFailed('full-storage')).toBe(false)
    expect(storage.getItem(storage.key(0)!)).toContain('不要丢掉')
  })

  it('round-trips text and the reply quote per conversation', () => {
    writeDraftText('chat-a', 'half-written idea')
    writeDraftQuote('chat-a', { author: 'Claude', text: 'the quoted answer' })

    expect(readDraft('chat-a')).toMatchObject({
      text: 'half-written idea',
      quote: { author: 'Claude', text: 'the quoted answer' }
    })
    // Another chat keeps its own draft.
    expect(readDraft('chat-b').text).toBe('')
  })

  it('round-trips pending image metadata and tolerates a missing IndexedDB', async () => {
    writeDraftText('chat-c', 'look at this')
    writeDraftImages('chat-c', [{ key: 'img-1', file: imageFile() }])

    const draft = readDraft('chat-c')
    expect(draft.text).toBe('look at this')
    expect(draft.images).toEqual([
      { key: 'img-1', name: 'shot.png', type: 'image/png', size: 3, lastModified: 1_700_000_000_000 }
    ])
    // Node has no IndexedDB; the text draft still loads and images simply come back empty.
    await expect(loadDraftImages('chat-c')).resolves.toEqual([])
  })

  it('stores image bytes through saveDraftImages without duplicating the metadata', async () => {
    await saveDraftImages('chat-d', [{ key: 'img-2', file: imageFile('paste.png') }])
    expect(readDraft('chat-d').images.map((image) => image.key)).toEqual(['img-2'])
  })

  it('reads a draft written by the old plain-text storage', () => {
    localStorage.setItem('assay.draft.chat-e', 'old text without JSON')
    expect(readDraft('chat-e')).toMatchObject({ text: 'old text without JSON', quote: null, images: [] })
  })

  it('ignores malformed JSON structures but keeps text that merely starts with a brace', () => {
    localStorage.setItem('assay.draft.chat-f', '{"text": 42}')
    expect(readDraft('chat-f').text).toBe('')

    localStorage.setItem('assay.draft.chat-g', '{not json')
    expect(readDraft('chat-g').text).toBe('{not json')
  })

  it('stores several reply quotes and still reads a single-quote draft', () => {
    const first = { author: 'Claude', text: 'first answer' }
    const second = { author: '你', text: 'second answer' }
    writeDraftQuotes('chat-quotes', [first, second])
    expect(readDraft('chat-quotes').quotes).toEqual([first, second])
    expect(readDraft('chat-quotes').quote).toEqual(first)

    localStorage.setItem('assay.draft.chat-old-quote', JSON.stringify({
      text: 'old', quote: second, images: [], references: []
    }))
    expect(readDraft('chat-old-quote').quotes).toEqual([second])
  })

  it('debounces storage writes and keeps the caret', () => {
    vi.useFakeTimers()
    try {
      writeDraftText('chat-debounce', 'abc', 2)
      writeDraftText('chat-debounce', 'abcd', 3)
      expect(localStorage.getItem('assay.draft.chat-debounce')).toBeNull()
      expect(readDraft('chat-debounce')).toMatchObject({ text: 'abcd', caret: 3 })
      vi.advanceTimersByTime(250)
      expect(JSON.parse(localStorage.getItem('assay.draft.chat-debounce') ?? '{}')).toMatchObject({
        text: 'abcd',
        caret: 3
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('flushes on demand and stores a caret without touching the text', () => {
    writeDraftText('chat-flush', 'hello')
    writeDraftCaret('chat-flush', 2)
    flushDraft('chat-flush')
    expect(JSON.parse(localStorage.getItem('assay.draft.chat-flush') ?? '{}')).toMatchObject({
      text: 'hello',
      caret: 2
    })
    expect(readDraft('chat-flush')).toMatchObject({ text: 'hello', caret: 2 })
  })

  it('moves a reference with the text around it', () => {
    writeDraftContent('chat-r', {
      text: 'see file',
      references: [{ start: 4, end: 8, target: { kind: 'file', path: '/repo/file.ts', relative: 'file.ts' } }]
    })
    writeDraftText('chat-r', 'see a file', 6)
    expect(readDraft('chat-r').references).toMatchObject([{ start: 6, end: 10 }])
  })


  it('clears text, quote and image metadata together', () => {
    writeDraftText('chat-h', 'sent already')
    writeDraftQuote('chat-h', { author: '你', text: 'quote' })
    writeDraftImages('chat-h', [{ key: 'img-3', file: imageFile() }])

    clearDraft('chat-h')

    expect(readDraft('chat-h')).toEqual({ text: '', quote: null, images: [], references: [] })
    expect(localStorage.getItem('assay.draft.chat-h')).toBeNull()
  })

  it('removes an accepted message but keeps the next draft typed while it was sending', () => {
    writeDraftText('chat-accepted', 'hello')
    writeDraftQuote('chat-accepted', { author: 'Claude', text: 'answer' })
    // 发送被接收后用户又写了下一句并贴了一张图，这些内容不属于刚才那条消息。
    writeDraftText('chat-accepted', 'next question')
    writeDraftImages('chat-accepted', [{ key: 'img-next', file: imageFile() }])

    const remaining = settleAcceptedDraft('chat-accepted', {
      text: 'hello',
      quotes: [{ author: 'Claude', text: 'answer' }],
      images: 0
    })

    expect(remaining).toMatchObject({ text: 'next question', quote: null })
    expect(remaining.images.map((image) => image.key)).toEqual(['img-next'])
    expect(readDraft('chat-accepted').text).toBe('next question')
  })

  it('removes a text-only message together with its quote when nothing newer remains', () => {
    writeDraftText('chat-plain', 'hello')
    writeDraftQuote('chat-plain', { author: 'Claude', text: 'answer' })

    settleAcceptedDraft('chat-plain', {
      text: 'hello',
      quotes: [{ author: 'Claude', text: 'answer' }],
      images: 0
    })

    expect(readDraft('chat-plain')).toEqual({ text: '', quote: null, images: [], references: [] })
    expect(localStorage.getItem('assay.draft.chat-plain')).toBeNull()
  })

  it('removes only the sent images when their keys are known', () => {
    writeDraftText('chat-keys', 'look at this')
    writeDraftImages('chat-keys', [{ key: 'img-sent', file: imageFile('old.png') }])
    // 发送期间用户又贴了一张新图，它不属于刚才那条消息。
    writeDraftImages('chat-keys', [
      { key: 'img-sent', file: imageFile('old.png') },
      { key: 'img-next', file: imageFile('new.png') }
    ])

    const remaining = settleAcceptedDraft('chat-keys', {
      text: 'look at this',
      quotes: [],
      images: 1,
      imageKeys: ['img-sent']
    })

    expect(remaining).toMatchObject({ text: '', images: [{ key: 'img-next' }] })
    expect(readDraft('chat-keys').images.map((image) => image.key)).toEqual(['img-next'])
  })

  it('clears the images and text an accepted message carried', () => {
    writeDraftText('chat-shot', 'look at this')
    writeDraftImages('chat-shot', [{ key: 'img-sent', file: imageFile() }])

    const remaining = settleAcceptedDraft('chat-shot', {
      text: 'look at this',
      quotes: [],
      images: 1
    })

    expect(remaining).toMatchObject({ text: '', images: [] })
    expect(readDraft('chat-shot').text).toBe('')
  })

  it('never throws when storage is blocked or full', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {
        throw new Error('blocked')
      }
    }
    vi.stubGlobal('localStorage', blocked)

    expect(readDraft('chat-i')).toEqual({ text: '', quote: null, images: [], references: [] })
    expect(() => writeDraftText('chat-i', 'still sends')).not.toThrow()
    expect(() => clearDraft('chat-i')).not.toThrow()
  })

  it('bounds the stored text to the protocol message limit', () => {
    writeDraftText('chat-j', 'x'.repeat(200_000))
    expect(readDraft('chat-j').text).toHaveLength(100_000)
  })

  it('keeps older drafts recoverable after the in-memory LRU evicts them', () => {
    for (let index = 0; index < 70; index++) {
      writeDraftText(`bulk-${index}`, `draft ${index}`)
      flushDraft(`bulk-${index}`)
    }
    writeDraftText('bulk-extra', 'extra')
    flushDraft('bulk-extra')
    expect(readDraft('bulk-0').text).toBe('draft 0')
    expect(readDraft('bulk-69').text).toBe('draft 69')
  })
})
