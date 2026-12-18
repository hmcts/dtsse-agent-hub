# Prototype feedback's recordings and page snapshots. The browser puts and gets blobs directly, by SAS the hub signs,
# so the hub never streams a recording.
#
# No account keys: every SAS is signed with a user delegation key the hub's own identity asks for, so a SAS is never
# worth more than that identity's role on the container, and removing the role revokes them all. AAT alone, as the
# hub's identity is.

locals {
  feedback_storage_enabled = local.credentials_enabled
  hub_origin               = "https://agent-hub.${var.env}.platform.hmcts.net"
}

resource "azurerm_storage_account" "feedback" {
  count = local.feedback_storage_enabled ? 1 : 0

  # 3–24 lower-case letters and digits, as dtsseagenthubaat; the chart builds its URL from the same name.
  name                = replace("${var.product}${var.component}${var.env}", "-", "")
  resource_group_name = data.azurerm_key_vault.key_vault.resource_group_name
  location            = var.location
  tags                = var.common_tags

  account_kind             = "StorageV2"
  account_tier             = "Standard"
  account_replication_type = "LRS"
  min_tls_version          = "TLS1_2"

  shared_access_key_enabled       = false
  default_to_oauth_authentication = true
  allow_nested_items_to_be_public = false

  identity {
    type = "SystemAssigned"
  }

  blob_properties {
    # The review shell uploads segments and the hub's pages play them, both from the hub's own origin.
    cors_rule {
      allowed_origins    = [local.hub_origin]
      allowed_methods    = ["GET", "HEAD", "PUT"]
      allowed_headers    = ["content-type", "x-ms-*"]
      exposed_headers    = ["content-length", "content-type", "etag", "x-ms-*"]
      max_age_in_seconds = 3600
    }
  }
}

resource "azurerm_storage_container" "feedback" {
  count = local.feedback_storage_enabled ? 1 : 0

  name                  = "feedback"
  storage_account_id    = azurerm_storage_account.feedback[0].id
  container_access_type = "private"
}

# A backstop for the hub's own sweep, which deletes by each project's retention (at most 365 days) and an archived
# project a week after it is archived: anything the sweep missed is gone after 400 days. The rule is held to the feedback
# container: the journey videos' container has no age backstop, since an age rule would delete a ready video whose row
# is still there. Its own sweep (src/assistant/video-store.ts) deletes uploads never finished and every blob no row names,
# which is all a backstop could safely delete.
resource "azurerm_storage_management_policy" "feedback" {
  count = local.feedback_storage_enabled ? 1 : 0

  storage_account_id = azurerm_storage_account.feedback[0].id

  rule {
    name    = "feedback-backstop"
    enabled = true

    filters {
      blob_types   = ["blockBlob"]
      prefix_match = ["${azurerm_storage_container.feedback[0].name}/"]
    }

    actions {
      base_blob {
        delete_after_days_since_modification_greater_than = 400
      }
    }
  }
}

resource "azurerm_role_assignment" "hub_feedback_blobs" {
  count = local.feedback_storage_enabled ? 1 : 0

  scope                = azurerm_storage_container.feedback[0].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.hub[0].principal_id
  principal_type       = "ServicePrincipal"
}

# Asking for a user delegation key is an account-level action, so this one cannot be held to the container.
resource "azurerm_role_assignment" "hub_feedback_delegator" {
  count = local.feedback_storage_enabled ? 1 : 0

  scope                = azurerm_storage_account.feedback[0].id
  role_definition_name = "Storage Blob Delegator"
  principal_id         = azurerm_user_assigned_identity.hub[0].principal_id
  principal_type       = "ServicePrincipal"
}

# The CFT Workspace's journey videos, in the same account and under the same rules: the pod puts each recording by a
# write-only SAS the hub signs and the browser plays it by a read SAS, so the hub never streams one. A container of its
# own keeps the role and any delete-everything away from prototype feedback's recordings.
resource "azurerm_storage_container" "assistant_videos" {
  count = local.feedback_storage_enabled ? 1 : 0

  name                  = "assistant-videos"
  storage_account_id    = azurerm_storage_account.feedback[0].id
  container_access_type = "private"
}

resource "azurerm_role_assignment" "hub_assistant_video_blobs" {
  count = local.feedback_storage_enabled ? 1 : 0

  scope                = azurerm_storage_container.assistant_videos[0].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.hub[0].principal_id
  principal_type       = "ServicePrincipal"
}

# The visual regression tool's runs: each run's report, and a baseline's captures, under the run's own folder. The run's
# Job puts them by write-only SAS the hub signs for that folder alone, and a check gets its baseline's by read SAS, so
# the Job holds no identity of its own. No age backstop: a verification's current baseline is kept until another
# replaces it, however old it is. The hub's sweep deletes a run's folder when the run expires or its verification goes.
resource "azurerm_storage_container" "visual_regression" {
  count = local.feedback_storage_enabled ? 1 : 0

  name                  = "visual-regression"
  storage_account_id    = azurerm_storage_account.feedback[0].id
  container_access_type = "private"
}

resource "azurerm_role_assignment" "hub_visual_regression_blobs" {
  count = local.feedback_storage_enabled ? 1 : 0

  scope                = azurerm_storage_container.visual_regression[0].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.hub[0].principal_id
  principal_type       = "ServicePrincipal"
}

# cath-service's GitHub Actions identity, the one its e2e tests sign in to Azure as, reads the bundle a check leaves for
# each draft pull request (`fix/<target>.tar.gz` in the run's folder) when the hub starts its ui-baseline-fix workflow.
# Read only, and only this container: the bundles hold the same AAT captures the reports show.
resource "azurerm_role_assignment" "cath_github_actions_visual_regression_reader" {
  count = local.feedback_storage_enabled ? 1 : 0

  scope                = azurerm_storage_container.visual_regression[0].id
  role_definition_name = "Storage Blob Data Reader"
  principal_id         = var.cath_github_actions_object_id
  principal_type       = "ServicePrincipal"
}
