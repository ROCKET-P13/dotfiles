local pickers = require("telescope.pickers")
local finders = require("telescope.finders")
local make_entry = require("telescope.make_entry")
local conf = require("telescope.config").values

local M = {}

local live_multi_grep = function(opts)
	opts = opts or {}
	opts.cwd = opts.cwd or vim.uv.cwd()
	local finder = finders.new_async_job({
		command_generator = function(prompt)
			if not prompt or prompt == "" then
				return nil
			end

			local pieces = vim.split(prompt, "  ")
			local args = { "rg" }

			if pieces[1] then
				table.insert(args, "-e")
				table.insert(args, pieces[1])
			end

			-- Everything after the first double space: tokens starting with "-"
			-- are passed to rg as flags, anything else is used as a glob.
			-- e.g. "foo  --hidden *.{yml,yaml}"
			for i = 2, #pieces do
				for token in pieces[i]:gmatch("%S+") do
					if token:sub(1, 1) == "-" then
						table.insert(args, token)
					else
						table.insert(args, "-g")
						table.insert(args, token)
					end
				end
			end

			---@diagnostic disable-next-line: deprecated
			return vim.tbl_flatten({
				args,
				{
					"--color=never",
					"--no-heading",
					"--with-filename",
					"--line-number",
					"--column",
					"--smart-case",
				},
			})
		end,
		entry_maker = make_entry.gen_from_vimgrep(opts),
		cwd = opts.cwd,
	})
	pickers
		.new(opts, {
			debounce = 100,
			prompt_title = "Multi Grep",
			finder = finder,
			previewer = conf.grep_previewer(opts),
			sorter = require("telescope.sorters").empty(),
			layout_config = {
				horizontal = {
					height = 0.6,
					width = 0.6,
				},
			},
		})
		:find()
end

M.setup = function()
	live_multi_grep()
end

return M
