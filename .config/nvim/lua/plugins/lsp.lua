local M = {
	"neovim/nvim-lspconfig",
	dependencies = {
		"stevearc/conform.nvim",
	},
	event = { "BufReadPre", "BufNewFile" },
	config = function()
		-- blink advertises snippet text, insert/replace ranges, and resolve of
		-- `command` plus `additionalTextEdits`. ts_ls uses those for JSX
		-- component items and their auto-imports.
		local capabilities = require("blink.cmp").get_lsp_capabilities(nil, true)

		vim.lsp.config("lua_ls", {
			capabilities = capabilities,
			root_markers = { ".luarc.json", ".luarc.jsonc", ".luarc", ".git" },
			root_dir = function(bufnr, on_dir)
				local path = vim.api.nvim_buf_get_name(bufnr)
				if path == "" then
					path = vim.fn.getcwd()
				end
				local config = vim.fn.stdpath("config")
				if vim.startswith(path, config .. "/") then
					on_dir(config)
					return
				end
				local root = vim.fs.root(path, { ".luarc.json", ".luarc.jsonc", ".luarc", ".git" })
				on_dir(root or vim.fn.stdpath("config"))
			end,
			settings = {
				Lua = {
					workspace = { checkThirdParty = false },
					diagnostics = {
						globals = { "vim" },
					},
				},
			},
		})

		-- csharp_ls (OmniSharp) does not emit IDE0005 unused-using diagnostics
		-- or C# 12 primary-constructor refactorings. roslyn_ls is the same
		-- Microsoft.CodeAnalysis.LanguageServer used by VS Code / Cursor.
		-- Roslyn withholds diagnostics unless dynamicRegistration is true
		-- (nvim-lspconfig lsp/roslyn_ls.lua).
		local roslyn_capabilities = vim.tbl_deep_extend("force", vim.deepcopy(capabilities), {
			textDocument = {
				diagnostic = {
					dynamicRegistration = true,
				},
			},
		})

		vim.lsp.config("roslyn_ls", {
			capabilities = roslyn_capabilities,
		})

		local ts_preferences = {
			includeCompletionsForModuleExports = true,
			includeCompletionsWithInsertText = true,
			includeCompletionsWithSnippetText = true,
			allowIncompleteCompletions = true,
			jsxAttributeCompletionStyle = "auto",
		}

		-- TypeScript 7 is the native compiler and does not ship `lib/tsserver.js`.
		-- `ts_ls` only knows how to drive the JavaScript tsserver, so on a 7.x
		-- workspace it warns and silently uses its bundled TypeScript 6. Language
		-- features then disagree with the `tsc` that actually builds the repo.
		-- Attach `tsc --lsp` when the nearest installed typescript is 7+, and
		-- keep `ts_ls` for older packages (and for projects with no local typescript).
		local tsc_bin_by_root = {}

		local function buffer_path(bufnr)
			local name = vim.api.nvim_buf_get_name(bufnr)
			if name == "" then
				return vim.fn.getcwd()
			end
			return name
		end

		local function nearest_typescript_package(path)
			local dir = vim.fs.dirname(path)
			while dir and dir ~= "" do
				local pkg = vim.fs.joinpath(dir, "node_modules", "typescript", "package.json")
				if vim.uv.fs_stat(pkg) then
					return pkg
				end
				local parent = vim.fs.dirname(dir)
				if not parent or parent == dir then
					break
				end
				dir = parent
			end
		end

		local function typescript_major(pkg_json)
			local fd = io.open(pkg_json, "r")
			if not fd then
				return nil
			end
			local content = fd:read("*a")
			fd:close()
			local ok, pkg = pcall(vim.json.decode, content)
			if not ok or type(pkg) ~= "table" or type(pkg.version) ~= "string" then
				return nil
			end
			return tonumber(pkg.version:match("^(%d+)"))
		end

		local function workspace_typescript_major(bufnr)
			local pkg = nearest_typescript_package(buffer_path(bufnr))
			if not pkg then
				return nil, nil
			end
			return typescript_major(pkg), pkg
		end

		-- Same root as nvim-lspconfig's ts_ls/tsc configs: lockfile wins over `.git`,
		-- and a closer deno project is left to denols.
		local function typescript_project_root(bufnr)
			local lockfiles = { "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock" }
			local root_markers = vim.fn.has("nvim-0.11.3") == 1 and { lockfiles, { ".git" } }
				or vim.list_extend(vim.deepcopy(lockfiles), { ".git" })

			local deno_root = vim.fs.root(bufnr, { "deno.json", "deno.jsonc" })
			local deno_lock_root = vim.fs.root(bufnr, { "deno.lock" })
			local project_root = vim.fs.root(bufnr, root_markers)
			if deno_lock_root and (not project_root or #deno_lock_root > #project_root) then
				return nil
			end
			if deno_root and (not project_root or #deno_root >= #project_root) then
				return nil
			end
			return project_root or vim.fn.getcwd()
		end

		vim.lsp.config("ts_ls", {
			capabilities = capabilities,
			-- `.tsx` attaches as `typescriptreact` via lspconfig's default
			-- filetypes. A `filetypes` list under `settings` is not that list.
			settings = {
				typescript = { preferences = ts_preferences },
				javascript = { preferences = ts_preferences },
			},
			root_dir = function(bufnr, on_dir)
				local major = workspace_typescript_major(bufnr)
				if major and major >= 7 then
					return
				end
				local root = typescript_project_root(bufnr)
				if root then
					on_dir(root)
				end
			end,
		})

		vim.lsp.config("tsc", {
			capabilities = capabilities,
			cmd = function(dispatchers, config)
				local bin = tsc_bin_by_root[(config or {}).root_dir] or "tsc"
				return vim.lsp.rpc.start({ bin, "--lsp", "--stdio" }, dispatchers)
			end,
			root_dir = function(bufnr, on_dir)
				local major, pkg = workspace_typescript_major(bufnr)
				if not major or major < 7 or not pkg then
					return
				end
				local root = typescript_project_root(bufnr)
				if not root then
					return
				end
				-- `node_modules/.bin/tsc` can point at a nested dependency
				-- (react-doctor ships TypeScript 5.9). The package next to the
				-- workspace `typescript` install is the one the project builds with.
				local bin = vim.fs.joinpath(vim.fs.dirname(pkg), "bin", "tsc")
				if vim.fn.executable(bin) ~= 1 then
					vim.notify(
						"tsc: TypeScript " .. major .. " has no executable bin/tsc at " .. bin,
						vim.log.levels.WARN
					)
					return
				end
				tsc_bin_by_root[root] = bin
				on_dir(root)
			end,
		})

		vim.lsp.config("tailwindcss", {
			capabilities = capabilities,
			-- Spawn the language server directly. lspconfig's default ships
			-- `cmd` as a function (to prefer a local `node_modules/.bin`
			-- copy), which the native `vim.lsp.enable` path does not invoke,
			-- so the server never started. A plain list spawns the global
			-- binary on $PATH directly.
			cmd = { "tailwindcss-language-server", "--stdio" },
			filetypes = {
				"html",
				"css",
				"scss",
				"less",
				"javascript",
				"javascriptreact",
				"typescript",
				"typescriptreact",
				"tsx",
				"jsx",
			},
			root_markers = {
				"tailwind.config.js",
				"tailwind.config.cjs",
				"tailwind.config.mjs",
				"tailwind.config.ts",
				"package.json",
			},
			root_dir = function(bufnr, on_dir)
				local path = vim.api.nvim_buf_get_name(bufnr)
				if path == "" then
					path = vim.fn.getcwd()
				end
				local root = vim.fs.root(path, { "package.json" })
				if not root then
					return
				end

				for _, f in ipairs({
					"tailwind.config.js",
					"tailwind.config.cjs",
					"tailwind.config.mjs",
					"tailwind.config.ts",
				}) do
					if vim.uv.fs_stat(root .. "/" .. f) then
						on_dir(root)
						return
					end
				end

				local fd = io.open(root .. "/package.json", "r")
				if not fd then
					return
				end
				local content = fd:read("*a")
				fd:close()
				local ok, pkg = pcall(vim.json.decode, content)
				if not ok or not pkg then
					return
				end
				if
					(pkg.dependencies and pkg.dependencies.tailwindcss)
					or (pkg.devDependencies and pkg.devDependencies.tailwindcss)
				then
					on_dir(root)
				end
			end,
		})

		vim.lsp.enable("lua_ls")
		vim.lsp.enable("ts_ls")
		vim.lsp.enable("tsc")
		vim.lsp.enable("eslint")
		vim.lsp.enable("roslyn_ls")
		vim.lsp.enable("cssls")
		vim.lsp.enable("html")
		vim.lsp.enable("jsonls")
		vim.lsp.enable("lemminx")
		vim.lsp.enable("tailwindcss")
		vim.lsp.enable("oxlint")

		vim.api.nvim_create_autocmd("BufRead", {
			pattern = "*.html",
			callback = function()
				if vim.bo.filetype == "xhtml" then
					vim.bo.filetype = "html"
				end
			end,
		})

		vim.api.nvim_create_autocmd("LspAttach", {
			callback = function(args)
				local client = vim.lsp.get_client_by_id(args.data.client_id)
				if not client then
					return
				end

				-- blink.cmp sends the same completion context to every attached
				-- client, so a trigger character that only tailwindcss registers
				-- (`:`, `-`, `!`, ...) reaches tsc as TriggerCharacter too.
				-- typescript-go panics on unknown trigger characters
				-- ("Unknown trigger character: :"). Downgrade those requests to
				-- Invoked for any client that did not register the character.
				if not client._trigger_char_guard then
					client._trigger_char_guard = true
					local orig_request = client.request
					client.request = function(self, method, params, ...)
						local ctx = method == "textDocument/completion" and type(params) == "table" and params.context
						if ctx and ctx.triggerCharacter then
							local provider = self.server_capabilities and self.server_capabilities.completionProvider
							local chars = provider and provider.triggerCharacters or {}
							if not vim.tbl_contains(chars, ctx.triggerCharacter) then
								params = vim.deepcopy(params)
								params.context = { triggerKind = vim.lsp.protocol.CompletionTriggerKind.Invoked }
							end
						end
						return orig_request(self, method, params, ...)
					end
				end

				if client.server_capabilities.semanticTokensProvider then
					client.server_capabilities.semanticTokensProvider = nil
				end

				vim.keymap.set(
					"n",
					"K",
					vim.lsp.buf.hover,
					vim.tbl_extend("force", { buffer = args.buf, silent = true }, { desc = "Hover documentation" })
				)

				-- Neovim highlights LSP document colors by default. Tailwind
				-- reports each color utility as a color range, which paints
				-- the class name. Keep the server; drop the swatches.
				if client.name == "tailwindcss" then
					vim.lsp.document_color.enable(false, { client_id = client.id })
				end

				if client.name == "lemminx" then
					client.server_capabilities.documentFormattingProvider = false
					client.server_capabilities.documentRangeFormattingProvider = false
				end

				if client.name == "html" then
					client.server_capabilities.documentFormattingProvider = false
					client.server_capabilities.documentRangeFormattingProvider = false
				end

				if client.name == "ts_ls" or client.name == "tsc" then
					client.server_capabilities.documentFormattingProvider = false
					client.server_capabilities.documentRangeFormattingProvider = false
				end

				if client.name == "eslint" then
					client.server_capabilities.documentFormattingProvider = true
					client.server_capabilities.documentRangeFormattingProvider = true
				end
			end,
		})

		local icons = require("config.icons")
		local severity = vim.diagnostic.severity

		vim.diagnostic.config({
			signs = {
				active = true,
				values = {
					{ name = "DiagnosticSignError", text = icons.diagnostics.Error },
					{ name = "DiagnosticSignWarn", text = icons.diagnostics.Warning },
					{ name = "DiagnosticSignHint", text = icons.diagnostics.Hint },
					{ name = "DiagnosticSignInfo", text = icons.diagnostics.Information },
				},
				text = {
					[severity.ERROR] = icons.diagnostics.Error,
					[severity.WARN] = icons.diagnostics.Warning,
					[severity.HINT] = icons.diagnostics.Hint,
					[severity.INFO] = icons.diagnostics.Information,
				},
				texthl = {
					[severity.ERROR] = "DiagnosticSignError",
					[severity.WARN] = "DiagnosticSignWarn",
					[severity.HINT] = "DiagnosticSignHint",
					[severity.INFO] = "DiagnosticSignInfo",
				},
				numhl = {
					[severity.ERROR] = "DiagnosticSignError",
					[severity.WARN] = "DiagnosticSignWarn",
					[severity.HINT] = "DiagnosticSignHint",
					[severity.INFO] = "DiagnosticSignInfo",
				},
			},
			virtual_text = false,
			update_in_insert = false,
			underline = true,
			severity_sort = true,
			float = {
				focusable = false,
				style = "minimal",
				border = "rounded",
				header = "",
				prefix = "",
			},
		})

		vim.keymap.set("n", "<C-k>", function()
			vim.diagnostic.open_float({
				scope = "line",
				focusable = false,
			})
		end, { desc = "Show line diagnostics" })

		vim.keymap.set("n", "]d", function()
			vim.diagnostic.jump({ count = 1, float = true })
		end, { desc = "Next diagnostic" })

		vim.keymap.set("n", "[d", function()
			vim.diagnostic.jump({ count = -1, float = true })
		end, { desc = "Previous diagnostic" })

		vim.keymap.set("n", "<leader>ca", vim.lsp.buf.code_action, { desc = "Code action (apply fix)" })
	end,
}

return M
