local ROOT_MARKERS = { ".git", "Makefile", "go.mod", "package.json", "pyproject.toml", "Cargo.toml" }

local function project_root()
  return vim.fs.root(0, ROOT_MARKERS) or vim.fn.getcwd()
end

local function relative_to_root()
  local full = vim.fn.expand("%:p")
  local root = project_root()
  if full == root then
    return vim.fn.fnamemodify(full, ":t")
  end
  local prefix = root .. "/"
  if vim.startswith(full, prefix) then
    return full:sub(#prefix + 1)
  end
  return vim.fn.expand("%")
end

vim.keymap.set("n", "<leader>cp", function()
  local path = relative_to_root()
  vim.fn.setreg("+", path)
  vim.notify("Copied: " .. path, vim.log.levels.INFO)
end, { desc = "Copy project-relative path to clipboard" })

-- `gx` opens the path under the cursor. This opens the buffer's own file,
-- which macOS `open` (via vim.ui.open) hands to the default browser.
vim.api.nvim_create_autocmd("FileType", {
  pattern = "html",
  callback = function(event)
    vim.keymap.set("n", "<leader>ob", function()
      local path = vim.api.nvim_buf_get_name(event.buf)
      if path == "" then
        vim.notify("Save the file before opening it in a browser", vim.log.levels.WARN)
        return
      end
      if vim.bo[event.buf].modified then
        vim.notify("Opening the saved file; the buffer has unsaved changes", vim.log.levels.WARN)
      end
      local _, err = vim.ui.open(path)
      if err then
        vim.notify(err, vim.log.levels.ERROR)
      end
    end, { buffer = event.buf, desc = "Open file in browser" })
  end,
})
