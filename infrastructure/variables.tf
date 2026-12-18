variable "env" {
  description = "Environment name, supplied by the pipeline."
  type        = string
}

variable "product" {
  description = "Product name, supplied by the pipeline."
  type        = string
}

variable "component" {
  description = "Component name, supplied by the pipeline."
  type        = string
  default     = "agent-hub"
}

variable "common_tags" {
  description = "Tags applied to every resource, supplied by the pipeline."
  type        = map(string)
}

variable "subscription_id" {
  description = "Subscription this deploys into, supplied by the pipeline from ARM_SUBSCRIPTION_ID."
  type        = string
}

variable "aks_subscription_id" {
  description = "Subscription holding the network the flexible server joins, supplied by the pipeline."
  type        = string
}

variable "jenkins_AAD_objectId" {
  description = "Object ID of the identity running this, granted admin on the server. Supplied by the pipeline."
  type        = string
}

variable "location" {
  description = "Azure region."
  type        = string
  default     = "uksouth"
}

variable "cath_github_actions_object_id" {
  description = "Object id of cath-service's GitHub Actions OIDC app registration (its e2e_oidc_object_id)."
  type        = string
  default     = "9a5a8d6f-c926-46e3-89d4-ed3472ea0edc"
}
