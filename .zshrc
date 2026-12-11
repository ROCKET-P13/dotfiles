# Homebrew (Apple Silicon)
eval "$(/opt/homebrew/bin/brew shellenv)"

# oh-my-zsh
export ZSH="$HOME/.oh-my-zsh"
ZSH_THEME="powerlevel10k/powerlevel10k"
export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"
export PATH="$PATH:$HOME/.dotnet/tools"
export NODE_ENV=development
plugins=(
  git
  zsh-autosuggestions
  zsh-syntax-highlighting
)

source $ZSH/oh-my-zsh.sh

# Powerlevel10k prompt config
[[ ! -r ~/.p10k.zsh ]] || source ~/.p10k.zsh

# Dotfiles are tracked by a normal git repo rooted at $HOME (gitdir ~/.git).
# Manage them in place with plain git from $HOME, e.g. `git add -f ~/.zshrc && git commit -m ... && git push`.
# ~/.gitignore ignores everything (*) so only tracked files are visible; use `git add -f` for new files.
export SUITECLOUD_CI=1
export SUITECLOUD_CI_PASSKEY="MJt1xcuD0PdfYdH5DnrygVutieOqAqza0WSO0wSu6hk"

export AWS_REGION=us-east-2
export AWS_PROFILE=PLAN_STG_Admin

export PATH="$PATH:$HOME/.dotnet/tools"

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"  # This loads nvm
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"  # This loads nvm bash_completion
export PATH="$HOME/.local/bin:$PATH"
alias vim="nvim"
export EDITOR="nvim"
export VISUAL="nvim"
