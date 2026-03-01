# Security Policy

## Supported Versions

We release security updates only for the latest major version of Synapse.  
Please update to the latest release to ensure you have the newest security fixes.

| Version    | Supported          |
| ---------- | ------------------ |
| 1.x.x      | ✅ Fully supported  |
| < 1.0.0    | ❌ Not supported    |

---

## Reporting a Vulnerability

We take the security of Synapse seriously.  
If you discover a security vulnerability, **please do not** open a public GitHub issue.  
Instead, contact us directly so we can investigate and fix the issue as quickly as possible.

**How to report:**
1. Email us at: **venkatachaitanya373@gmail.com**
2. Include:
   - A detailed description of the vulnerability
   - Steps to reproduce
   - Any proof-of-concept code or screenshots
   - Your contact information for follow-up

We aim to respond to all reports within **48 hours** and provide a fix or mitigation within **14 days**, depending on severity.

---

## Security Guidelines for Contributors

If you are contributing code to Synapse, please:
- Avoid introducing dependencies with known vulnerabilities.
- Validate all user input to prevent injection attacks.
- Use secure storage for sensitive data (e.g., encryption at rest).
- Follow the principle of least privilege when writing new features.
- Never hardcode API keys, passwords, or secrets in the repository.

---

## Disclosure Policy

We follow **responsible disclosure** principles:
- We will acknowledge your report within **2 business days**.
- We will work with you to validate and resolve the issue.
- We will publicly disclose the vulnerability only after a fix is available.
- If requested, we will credit you for the discovery.

Thank you for helping us make Synapse more secure.
