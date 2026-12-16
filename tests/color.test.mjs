import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { loadClientPlugin } from './_client-loader.mjs'

let colors

before(async () => {
  const { plugin } = await loadClientPlugin()
  colors = plugin.__internals
})

describe('HSVA', () => {
  it('accepts in-range colours and wraps the hue', () => {
    assert.deepEqual(colors.normalizeHsva([10, 0.5, 0.5, 1]), [10, 0.5, 0.5, 1])
    assert.deepEqual(colors.normalizeHsva([360, 0.5, 0.5, 1]), [0, 0.5, 0.5, 1])
    assert.deepEqual(colors.normalizeHsva([-10, 0.5, 0.5, 1]), [350, 0.5, 0.5, 1])
    assert.equal(colors.normalizeHsva([10, 1.5, 0.5, 1]), undefined)
    assert.equal(colors.normalizeHsva([10, 0.5, 0.5]), undefined)
    assert.equal(colors.normalizeHsva(['10', 0.5, 0.5, 1]), undefined)
  })
})

describe('HSV ↔ RGB', () => {
  it('converts the primaries', () => {
    assert.deepEqual(colors.hsvToRgb(0, 1, 1), [255, 0, 0])
    assert.deepEqual(colors.hsvToRgb(120, 1, 1), [0, 255, 0])
    assert.deepEqual(colors.hsvToRgb(240, 1, 1), [0, 0, 255])
    assert.deepEqual(colors.hsvToRgb(0, 0, 0), [0, 0, 0])
    assert.deepEqual(colors.hsvToRgb(0, 0, 1), [255, 255, 255])
  })

  it('round-trips every hue at a full saturation and value', () => {
    for (let hue = 0; hue < 360; hue += 15) {
      const [red, green, blue] = colors.hsvToRgb(hue, 1, 1)
      const [back] = colors.rgbToHsv(red, green, blue)
      // Integer RGB quantisation costs up to half a step per channel; a degree is plenty.
      const delta = Math.min(Math.abs(back - hue), 360 - Math.abs(back - hue))
      assert.ok(delta < 1, `hue ${hue} came back as ${back}`)

    }
  })
})

describe('hex', () => {
  it('writes six-digit hex and the eight-digit form with alpha', () => {
    assert.equal(colors.toHex([0, 1, 1, 1]), '#ff0000')
    assert.equal(colors.toHex8([0, 1, 1, 1]), '#ff0000ff')
    assert.equal(colors.toHex8([120, 1, 1, 0.5]), '#00ff0080')
  })

  it('parses #rgb, #rrggbb and #rrggbbaa, keeping the alpha exactly', () => {
    assert.deepEqual(colors.parseHex('#f00'), [0, 1, 1, 1])
    assert.deepEqual(colors.parseHex('#00ff00'), [120, 1, 1, 1])
    const withAlpha = colors.parseHex('#00ff0080')
    assert.equal(withAlpha[3], 128 / 255)
    const amber = colors.parseHex('ffb224')
    assert.ok(Math.abs(amber[0] - 38.904) < 0.01)
    assert.ok(Math.abs(amber[1] - 0.8588) < 0.001)
    assert.equal(amber[2], 1)

  })

  it('falls back to the caller alpha when the text carries none', () => {
    assert.equal(colors.parseHex('#f00', 0.25)[3], 0.25)
    assert.equal(colors.parseHex('nope'), undefined)
    assert.equal(colors.parseHex(''), undefined)
  })
})

describe('css', () => {
  it('renders an rgba string, including the alpha', () => {
    assert.equal(colors.cssOf([0, 1, 1, 0.5]), 'rgba(255, 0, 0, 0.5)')
  })

  it('shows RGBA inputs as 0-255 plus a 0-100 alpha', () => {
    assert.deepEqual(colors.rgbaOf([120, 1, 1, 0.4]), [0, 255, 0, 40])
  })
})

describe('alpha round-trip', () => {
  it('keeps alpha through every display conversion', () => {
    for (const alpha of [0, 0.01, 0.25, 0.5, 0.75, 0.99, 1]) {
      const hsva = [210, 0.6, 0.7, alpha]
      const hex8 = colors.toHex8(hsva)
      const back = colors.parseHex(hex8)
      assert.ok(Math.abs(back[3] - alpha) < 1 / 255 + 1e-9, `alpha ${alpha} came back as ${back[3]}`)
      assert.deepEqual(colors.normalizeHsva(back), back)
    }
  })
})
