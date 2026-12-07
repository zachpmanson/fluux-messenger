import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeployStamp } from './DeployStamp'

const revision = 'ab23456789abcdef0123456789abcdef01234567'

function mockStamp(data: unknown) {
  const json = vi.fn().mockResolvedValue(data)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json }))
  return json
}

afterEach(() => vi.unstubAllGlobals())

describe('DeployStamp', () => {
  it('shows the actual stamp date in Melbourne and links to the bundled revision', async () => {
    mockStamp({ revision, deployedAt: '2026-12-06T14:00:00Z' })
    render(<DeployStamp revision={revision} />)
    expect(await screen.findByText('2026-12-07')).toHaveAttribute('datetime', '2026-12-06T14:00:00Z')
    expect(screen.getByRole('link')).toHaveAttribute('href', `https://github.com/zachpmanson/fluux-messenger/commit/${revision}`)
  })

  it.each([
    { revision: 'c'.repeat(40), deployedAt: '2026-12-06T14:00:00Z' },
    { revision, deployedAt: 'not-a-date' },
  ])('never attaches a mismatched or invalid date to the bundled revision', async data => {
    const json = mockStamp(data)
    render(<DeployStamp revision={revision} />)
    await waitFor(() => expect(json).toHaveBeenCalledOnce())
    expect(screen.getByRole('link')).toHaveTextContent('ab23456')
    expect(document.querySelector('time')).toBeNull()
  })
})
