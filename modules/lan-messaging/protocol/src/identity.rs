use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{self, KeyPair},
};
use sha2::{Digest, Sha256};

pub fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}

pub fn nonce() -> Result<String> {
    let mut data = [0u8; 32];
    SystemRandom::new()
        .fill(&mut data)
        .map_err(|_| Error::Identity)?;
    Ok(B64.encode(data))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub struct Identity(signature::EcdsaKeyPair);
impl Identity {
    pub fn generate() -> Result<Vec<u8>> {
        Ok(signature::EcdsaKeyPair::generate_pkcs8(
            &signature::ECDSA_P256_SHA256_ASN1_SIGNING,
            &SystemRandom::new(),
        )
        .map_err(|_| Error::Identity)?
        .as_ref()
        .to_vec())
    }
    pub fn open(pkcs8: &[u8]) -> Result<Self> {
        signature::EcdsaKeyPair::from_pkcs8(
            &signature::ECDSA_P256_SHA256_ASN1_SIGNING,
            pkcs8,
            &SystemRandom::new(),
        )
        .map(Self)
        .map_err(|_| Error::Identity)
    }
    pub fn public(&self) -> String {
        B64.encode(self.0.public_key().as_ref())
    }
    pub fn device(&self) -> String {
        digest(self.0.public_key().as_ref())
    }
    fn sign(&self, body: &[u8]) -> Result<String> {
        let sig = self
            .0
            .sign(&SystemRandom::new(), body)
            .map_err(|_| Error::Identity)?;
        Ok(B64.encode(sig.as_ref()))
    }
    pub fn seal(&self, event: &Event) -> Result<Envelope> {
        event.validate()?;
        if event.device != self.device() {
            return Err(Error::Identity);
        }
        let body = serde_json::to_string(event)?;
        if body.len() > BODY_MAX + 4096 {
            return Err(Error::Invalid);
        }
        Ok(Envelope {
            signature: self.sign(body.as_bytes())?,
            body,
        })
    }
    pub fn prove_pairing(&self, invite: &str, token_digest: &str, label: &str) -> Result<String> {
        self.sign(&pairing_input(invite, token_digest, label)?)
    }
}

fn pairing_input(invite: &str, token_digest: &str, label: &str) -> Result<Vec<u8>> {
    Ok(serde_json::to_vec(&(
        "coolzhu-pair-v1",
        invite,
        token_digest,
        label,
    ))?)
}

pub fn verify_pairing(
    public: &str,
    invite: &str,
    token_digest: &str,
    label: &str,
    signature: &str,
) -> Result<String> {
    verify(
        public,
        &pairing_input(invite, token_digest, label)?,
        signature,
    )
}

fn verify(public: &str, body: &[u8], proof: &str) -> Result<String> {
    if public.len() != 87 || proof.len() > 100 {
        return Err(Error::Identity);
    }
    let key = B64.decode(public).map_err(|_| Error::Identity)?;
    let sig = B64.decode(proof).map_err(|_| Error::Identity)?;
    signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_ASN1, &key)
        .verify(body, &sig)
        .map_err(|_| Error::Identity)?;
    Ok(digest(key))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub body: String,
    pub signature: String,
}
impl Envelope {
    pub fn open(&self, public: &str) -> Result<Event> {
        if self.body.len() > BODY_MAX + 4096 {
            return Err(Error::Invalid);
        }
        let device = verify(public, self.body.as_bytes(), &self.signature)?;
        let event: Event = serde_json::from_str(&self.body)?;
        if device != event.device {
            return Err(Error::Identity);
        }
        event.validate()?;
        Ok(event)
    }
}

/// 运行凭据不能作为事件或配对申请重放。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Attestation {
    pub body: String,
    pub signature: String,
}
fn control_body(body: &str) -> Result<Vec<u8>> {
    if body.len() > BODY_MAX {
        return Err(Error::Invalid);
    }
    let mut data = b"coolzhu-lan-control-v1\0".to_vec();
    data.extend_from_slice(body.as_bytes());
    Ok(data)
}
impl Identity {
    pub fn attest<T: Serialize>(&self, data: &T) -> Result<Attestation> {
        let body = serde_json::to_string(data)?;
        Ok(Attestation {
            signature: self.sign(&control_body(&body)?)?,
            body,
        })
    }
}
impl Attestation {
    pub fn read<T: serde::de::DeserializeOwned>(&self, device: &str, public: &str) -> Result<T> {
        if verify(public, &control_body(&self.body)?, &self.signature)? != device {
            return Err(Error::Identity);
        }
        Ok(serde_json::from_str(&self.body)?)
    }
}
