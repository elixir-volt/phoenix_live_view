defmodule Phoenix.LiveView.VaporRendered do
  @moduledoc false

  # First-class Vapor render node.
  #
  # Unlike `%Phoenix.LiveView.Rendered{}` which is optimized for
  # HTML statics/dynamics and morphdom patching, VaporRendered
  # represents a patchable structural tree with explicit slot,
  # branch, and list semantics.
  #
  # ## Fields
  #
  #   * `fingerprint` - stable template/schema identity
  #   * `html` - initial HTML for first mount (used by stock LiveView join path)
  #   * `schema` - static structural tree describing the patchable shape
  #   * `dynamic` - function `(track_changes? :: boolean()) -> patch_payload`
  #     where patch_payload is a map with optional keys:
  #       * `:slots` - %{slot_id => value}
  #       * `:branches` - %{branch_id => %{active: variant_id, patch: nested_payload}}
  #       * `:lists` - %{list_id => [op, ...]}
  #       * `:subtrees` - %{subtree_id => nested_payload}
  #   * `root` - whether this is a root element (same semantics as Rendered.root)

  @enforce_keys [:fingerprint, :html, :schema, :dynamic]
  defstruct [:fingerprint, :html, :schema, :dynamic, root: true]

  @type slot_id :: non_neg_integer() | String.t()
  @type branch_id :: String.t()
  @type list_id :: String.t()

  @type patch_payload :: %{
          optional(:slots) => %{slot_id() => String.t() | nil},
          optional(:branches) => %{branch_id() => branch_patch()},
          optional(:lists) => %{list_id() => [list_op()]},
          optional(:subtrees) => %{String.t() => patch_payload()}
        }

  @type branch_patch :: %{
          active: String.t() | non_neg_integer(),
          patch: patch_payload()
        }

  @type list_op ::
          {:insert, String.t(), non_neg_integer(), patch_payload()}
          | {:update, String.t(), patch_payload()}
          | {:move, String.t(), non_neg_integer()}
          | {:remove, String.t()}

  @type t :: %__MODULE__{
          fingerprint: integer(),
          html: String.t(),
          schema: map(),
          dynamic: (boolean() -> patch_payload()),
          root: boolean()
        }
end
