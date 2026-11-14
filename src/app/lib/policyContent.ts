/**
 * The text of the Terms and Conditions and the Privacy Policy shown from the Login page.
 *
 * Every statement here is limited to what the system actually does or defines:
 *  - roles are Admin and Staff; some changes go through review/approval; relevant actions are recorded in audit logs (account, role, action,
 *    affected record, outcome, time, and technical details such as IP address, device and browser);
 *  - account details are the display name, email address, role and status; sign-in uses a password plus an emailed one-time code;
 *  - researchers who request data supply a name, email, organization and purpose.
 * Nothing is invented: there is no retention period, no data-protection officer, no data-sharing agreement and no effective date because the
 * project defines none. Contact details come ONLY from the configured system settings and are left out when they are not configured.
 */

export interface PolicySection {
  id: string;
  title: string;
  paragraphs?: string[];
  items?: string[];
  /** A sentence after the list. */
  closing?: string;
}

export interface PolicyContact {
  systemName: string;
  organization: string;
  email: string;
  phone: string;
}

/** The statute, named exactly: the law's number and its common name. */
export const DATA_PRIVACY_ACT = "Republic Act No. 10173, also known as the Data Privacy Act of 2012";

const present = (value: string | undefined) => (value ?? "").trim();

/** "Contact: a@b.c · +63 …" built only from what is configured; `null` when nothing is configured. */
export function contactLine(contact: PolicyContact): string | null {
  const parts = [present(contact.email), present(contact.phone)].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function termsSections(contact: PolicyContact): PolicySection[] {
  const organization = present(contact.organization);
  const reporting = contactLine(contact);
  return [
    {
      id: "purpose",
      title: "Purpose and acceptance",
      paragraphs: [
        `These Terms and Conditions explain how the ${contact.systemName} may be used. The system supports the management of marine protected area (MPA) records, spatial information, ordinances and assessments, and the public information that is published from them${organization ? `, in line with the policies of ${organization}` : ""}.`,
        "By signing in to the management functions you agree to use the system for that purpose and in line with these Terms and any other applicable policies. If you do not agree, please do not sign in.",
      ],
    },
    {
      id: "access",
      title: "Authorized access",
      items: [
        "The management functions are available only to accounts that have been authorized by the system administrators.",
        "Each account has an assigned role, and you may only perform the actions that your role permits.",
      ],
    },
    {
      id: "account",
      title: "Account responsibility",
      items: [
        "You are responsible for keeping your password and verification codes confidential.",
        "Do not share your credentials or let another person use your account.",
        "Sign out when you finish, especially on a shared device.",
        "If you suspect that your account has been used without your permission, report it to a system administrator promptly.",
      ],
      closing: reporting ? `Contact for reporting: ${reporting}.` : undefined,
    },
    {
      id: "use",
      title: "Appropriate use",
      paragraphs: ["You must not:"],
      items: [
        "attempt to access accounts, data or functions that you are not authorized to use;",
        "misuse the privileges of your account;",
        "deliberately alter, delete or destroy records outside the authorized workflows;",
        "try to bypass security, sign-in or approval controls; or",
        "use the system for unrelated or unlawful activity.",
      ],
    },
    {
      id: "accuracy",
      title: "Accuracy of records and submissions",
      paragraphs: ["You are expected to enter accurate and complete information in the records, reports and assessments you create or submit, and to correct mistakes you notice through the available workflows."],
    },
    {
      id: "audit",
      title: "Audit and accountability",
      paragraphs: ["Relevant actions in the system, such as changes to records, approvals and administrative actions, may be recorded in audit logs together with the account that performed them and when. Administrators may review these logs for security, accountability, administrative review and troubleshooting."],
    },
    {
      id: "roles",
      title: "Roles and approvals",
      paragraphs: ["Some changes are reviewed or approved by an administrator before they take effect, and submitting a change does not guarantee that it will be approved. Work within the permissions assigned to you and do not try to get around a review step."],
    },
    {
      id: "availability",
      title: "System availability",
      paragraphs: ["The system may be unavailable or slower from time to time because of maintenance, connectivity or technical issues. No level of availability is promised."],
    },
    {
      id: "privacy",
      title: "Privacy",
      paragraphs: ["How personal information is handled is described in the Privacy Policy, which forms part of how you should understand these Terms."],
    },
    {
      id: "changes",
      title: "Changes to these Terms",
      paragraphs: ["These Terms may be updated as the system and the organization's requirements change. The version shown in the system is the current version."],
    },
  ];
}

export function privacySections(contact: PolicyContact): PolicySection[] {
  const organization = present(contact.organization);
  const line = contactLine(contact);
  return [
    {
      id: "scope",
      title: "Scope",
      paragraphs: [
        `This policy explains how personal information is handled in the ${contact.systemName}${organization ? `, operated by ${organization}` : ""}. It covers the accounts of the people who sign in to the management functions and the information those accounts produce while they use the system.`,
        "The public map and the public information pages do not require an account.",
      ],
    },
    {
      id: "information",
      title: "Information processed",
      paragraphs: ["Depending on how you use the system, the following is processed:"],
      items: [
        "Account details: your name, email address, role and account status, and whether your email address has been verified.",
        "Sign-in information: the password you use to sign in, the one-time verification codes sent to your email address, and the session information that keeps you signed in during your browser session.",
        "Audit log entries: the account and role that performed an action, what was done, the record it affected, the outcome and the time, together with technical details such as IP address, device and browser.",
        "Records you submit while signed in: for example incident reports, assessments and approval requests are associated with your account as the person who submitted or reviewed them.",
        "Research data requests: people who request research data through the Researcher Portal supply their name, email address, organization and the purpose of the request.",
      ],
    },
    {
      id: "purpose",
      title: "Purpose of processing",
      paragraphs: ["Personal information is processed to:"],
      items: [
        "authenticate you and apply role-based access;",
        "administer accounts;",
        "run review and approval workflows;",
        "keep audit trails for security and accountability; and",
        "operate and support the MPA management system, including the emails it sends (verification codes and similar messages).",
      ],
    },
    {
      id: "framework",
      title: "Privacy framework",
      paragraphs: [
        `This policy is intended to be read together with ${DATA_PRIVACY_ACT}, and its implementing rules and regulations. The system is designed to handle personal information with consideration for applicable Philippine data-protection requirements, for legitimate system purposes and with appropriate protection. This policy does not by itself certify compliance with any law.`,
      ],
    },
    {
      id: "disclosure",
      title: "Access and disclosure",
      paragraphs: [
        "Access to personal information within the system is governed by assigned roles, system permissions and authorized administrative workflows. For example, administrators can view account details and audit logs as their role allows.",
        "The public pages are designed to present MPA information, not account information. Information may also be disclosed where the law or a lawful order requires it.",
      ],
    },
    {
      id: "security",
      title: "Security",
      paragraphs: ["The system uses authenticated access with email verification, role-based permissions, audit logging and controlled administrative workflows to help protect personal information. Detailed security measures are not published. No system can be guaranteed to be completely secure."],
    },
    {
      id: "retention",
      title: "Retention",
      paragraphs: ["No specific retention period is stated here. Information is kept for as long as it is needed for legitimate operational, legal and administrative requirements."],
    },
    {
      id: "rights",
      title: "Your rights",
      paragraphs: [
        "Under the Data Privacy Act of 2012, and where they apply, you may have rights such as being informed about the processing of your personal information, access to it, correction of it, and objection to its processing, among others recognized by law.",
        "The system does not provide an in-app request form for these rights. To exercise them, contact the organization using the details below.",
      ],
    },
    {
      id: "contact",
      title: "Contact",
      paragraphs: [
        organization ? `Questions about this policy or about your personal information can be directed to ${organization}.` : "Questions about this policy or about your personal information can be directed to the system administrators.",
        ...(line ? [`Contact: ${line}.`] : []),
      ],
    },
    {
      id: "updates",
      title: "Changes to this policy",
      paragraphs: ["This policy may be updated as the system and the organization's requirements change. The version shown in the system is the current version."],
    },
  ];
}
