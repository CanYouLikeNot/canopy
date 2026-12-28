// Playwright can report document.hasFocus() while the native Mac window
// is behind another application. Check the same window state as the
// approval broker and wait for AppKit to finish activating the test app.
export async function foreground(client, page) {
  for (let i = 0; i < 90; i++) {
    const ready = await client.evaluate(
      ({ app, BrowserWindow }, activate) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win.isVisible() && win.isFocused()) return true
        if (activate) {
          if (!win.isVisible()) win.show()
          app.focus({ steal: true })
          win.focus()
        }
        return false
      },
      i % 15 === 0,
    )
    if (ready) return
    await page.waitForTimeout(120)
  }
  throw Error('The isolated test app did not acquire native focus.')
}
