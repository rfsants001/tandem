#include "TandemSharedSwitch.h"
#include "GameFramework/Pawn.h"
#include "Net/UnrealNetwork.h"

UTandemSharedSwitch::UTandemSharedSwitch()
{
    SetIsReplicatedByDefault(true);
}

bool UTandemSharedSwitch::OpenFor(const APawn* RequestingPawn, float MaxDistance)
{
    const AActor* Owner = GetOwner();
    if (!Owner || !Owner->HasAuthority() || !IsValid(RequestingPawn)
        || RequestingPawn->GetWorld() != Owner->GetWorld() || !FMath::IsFinite(MaxDistance)
        || MaxDistance <= 0.f || MaxDistance > 500.f
        || FVector::DistSquared(RequestingPawn->GetActorLocation(), Owner->GetActorLocation()) > FMath::Square(MaxDistance))
    {
        return false;
    }
    if (!bOpened)
    {
        bOpened = true;
        OnChanged.Broadcast(true);
    }
    return true;
}

void UTandemSharedSwitch::OnRep_Opened()
{
    OnChanged.Broadcast(bOpened);
}

void UTandemSharedSwitch::GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const
{
    Super::GetLifetimeReplicatedProps(OutLifetimeProps);
    DOREPLIFETIME(UTandemSharedSwitch, bOpened);
}
