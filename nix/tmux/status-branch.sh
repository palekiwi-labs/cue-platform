dir="${1:-.}"

if [ "$(git -C "$dir" rev-parse --is-inside-work-tree 2>/dev/null)" != "true" ]; then
    exit 0
fi

branch="$(git -C "$dir" symbolic-ref --quiet --short HEAD 2>/dev/null)"
if [ -z "$branch" ]; then
    branch="$(git -C "$dir" rev-parse --short HEAD 2>/dev/null)"
    if [ -z "$branch" ]; then
        exit 0
    fi
fi

behind_default=""
base=""
pr=""
behind_base=""

prefix="branch.$branch."
while IFS=$'\n' read -r -d '' key value; do
    case "$key" in
        "$prefix"behindDefault|"$prefix"behinddefault) behind_default="$value" ;;
        "$prefix"base) base="$value" ;;
        "$prefix"pr) pr="$value" ;;
        "$prefix"behindBase|"$prefix"behindbase) behind_base="$value" ;;
    esac
done < <(git -C "$dir" config --local --null --get-regexp '^branch\..*\.(behindDefault|base|pr|behindBase)$' 2>/dev/null)

if [ "$behind_default" = "true" ]; then
    out="#[fg=yellow,dim,bold]$branch"
else
    out="#[fg=green]$branch"
fi

if [ -n "$base" ]; then
    if [ "$behind_base" = "true" ]; then
        base_color="yellow"
    else
        base_color="white"
    fi
    if [ -n "$pr" ]; then
        out="$out #[fg=green,dim,bold]#$pr"
    fi
    out="$out #[fg=white,nobold,dim]-> #[fg=$base_color,bold]$base"
fi

printf '%s#[default]' "$out"
